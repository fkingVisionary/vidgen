import {
  GENERATIVE_METHODS,
  RECORD_TREATMENTS,
  SHOT_LIMITS,
  SOURCING_METHODS,
  STORYBOARD_FINDING_SEVERITY,
  TREATMENT_CLASS_RULES,
  UNREAL_REALISMS,
  type ContinuitySpec,
  type InformationClass,
  type Presentation,
  type ScriptBlockClass,
  type ShotSubjectDetail,
  type StoryboardFindingKind,
  type StoryboardQaFinding,
  type StorySequenceV2,
  type UncertaintyDevice,
  type VisualTreatment,
} from '@docengine/core';
import type { DraftBlock } from '@docengine/script';
import { checkFigures, checkPerson, extractFigures, isYear, mentionsName, nameTokens, normalize, quoteFoundIn, unknownProperNouns, wordTokens } from '@docengine/story/shared';
import { CARRIED_SHARE, avoidedMatches, avoidWords, periodDetails, shownBetween, shownWords, showsAll, stem, visibleText } from './anachronism.ts';
import { shotSubjectKeys } from './continuity.ts';
import { droppedReferences, type PlannedShot, type PlannedStoryboard, type PlannedSubject, type StoryboardFacts } from './draft.ts';
import { beatBases, claimFacts, contextClaims, coveredClaims, inheritedMustAvoid, inheritedMustShow, isFictional, isReal, labelObligation, shownClaimKeys, shownFacts, type ClaimFact } from './inherit.ts';
import { rhythmFindings } from './rhythm.ts';
import { spokenMarkingMissing, wordsHeardOver } from './spoken.ts';
import { minDurationMs, rangeOf, silenceInside } from './timing.ts';

/**
 * Deterministic storyboard QA (§2.10, brief §24 and the guardrails of
 * §11). Blocking findings cover the timeline (every word mapped once, shots
 * tiling the clock, possible durations), the structure (treatment, asset
 * requirement, class) and the evidence: no uncertain material shown as
 * fact, no generated records, fiction kept out of documented scenes and
 * away from real people, no invented characters or generated likenesses of
 * real people, invented details never in a documented shot, overlays that
 * rest on evidence, devices that are really there. Warnings are for a
 * person to weigh. Everything runs on structured data; prose heuristics
 * only ever warn.
 */

const finding = (kind: StoryboardFindingKind, ref: string | null, detail: string): StoryboardQaFinding => ({ kind, severity: STORYBOARD_FINDING_SEVERITY[kind], ref, detail });

/** Data treatments draw a chart, timeline or map: they need a data requirement. */
export const DATA_TREATMENTS: readonly VisualTreatment[] = ['DATA_VISUALIZATION', 'INFOGRAPHIC', 'TIMELINE', 'MAP_ANIMATION'];
/** Treatments that assert a record, data or a likeness (factual over FRAMING narration: a warning). */
const FACTUAL_TREATMENTS: readonly VisualTreatment[] = [...RECORD_TREATMENTS, 'DATA_VISUALIZATION', 'INFOGRAPHIC', 'TIMELINE', 'MAP_ANIMATION', 'DIAGRAM', 'PORTRAIT'];

/** The devices that keep each presentation from being shown as fact in a reconstruction (rule 6). NARRATOR_LED never does. */
const DEVICES_FOR: Readonly<Record<Exclude<Presentation, 'STATE'>, readonly UncertaintyDevice[] | 'VISIBLE'>> = {
  HEDGE: 'VISIBLE',
  PRESENT_AS_DISPUTED: ['COMPETING_VERSIONS', 'SOURCE_SHOWN', 'LABELLED_LEGEND'],
  PRESENT_AS_UNCONFIRMED: ['SOURCE_SHOWN', 'ABSENCE', 'STYLISED_UNREAL', 'LABELLED_LEGEND'],
  INVESTIGATE_AS_MYTH: ['LABELLED_LEGEND', 'STYLISED_UNREAL', 'COMPETING_VERSIONS'],
};

const visible = (d: UncertaintyDevice) => d !== 'NONE' && d !== 'NARRATOR_LED';

/** A date or place stamp says what a documented setting field says: its figures and its name words are all in it. */
function inDocumented(stamp: string, field: { value: string; basis: string }): boolean {
  if (field.basis !== 'DOCUMENTED' || !field.value.trim()) return false;
  const figures = extractFigures(stamp);
  const words = nameTokens(stamp);
  const have = new Set([...extractFigures(field.value), ...wordTokens(field.value)]);
  return figures.length + words.length > 0 && [...figures, ...words].every((x) => have.has(x));
}

/** What a shot covers and shows, read from the narration and the version's subjects. */
export interface ShotContext {
  /** The blocks whose words it supports (a silence-only shot: the blocks either side). */
  blocks: DraftBlock[];
  /** The blocks heard while it is seen (its lead-in and tail-out included). */
  visualBlocks: DraftBlock[];
  sequences: (StorySequenceV2 | null)[];
  /** The sequence where it starts. */
  sequence: StorySequenceV2 | null;
  narrationClasses: ScriptBlockClass[];
  beatBases: InformationClass[];
  /** Its subjects with their specs (unknown keys left out). */
  subjects: { key: string; spec: ContinuitySpec; detail: ShotSubjectDetail }[];
  claims: ClaimFact[];
}

export function shotContext(shot: Pick<PlannedShot, 'narration' | 'silenceAt' | 'startMs' | 'endMs' | 'subjects' | 'claims'>, facts: StoryboardFacts, subjects: ReadonlyMap<string, { spec: ContinuitySpec }>): ShotContext {
  const spine = facts.spine;
  const blockOf = (key: string) => spine.block(key)?.block;
  let keys: string[] = [];
  if (shot.narration) {
    const r = rangeOf(spine, shot.narration);
    if (typeof r !== 'string') keys = [...new Set(spine.words.slice(r.from.position, r.to.position).map((w) => w.blockKey))];
  } else if (shot.silenceAt) {
    const p = spine.point(shot.silenceAt);
    if (p) keys = [...new Set([spine.words[p.position - 1]?.blockKey, spine.words[p.position]?.blockKey].filter((k): k is string => !!k))];
  }
  const blocks = keys.flatMap((k) => (blockOf(k) ? [blockOf(k)!] : []));
  const seen = shot.startMs !== null && shot.endMs !== null ? spine.words.filter((w) => w.heard.startMs < shot.endMs! && w.heard.endMs > shot.startMs!).map((w) => w.blockKey) : [];
  const visualBlocks = [...new Set([...keys, ...seen])].flatMap((k) => (blockOf(k) ? [blockOf(k)!] : []));
  const sequenceOf = (b: DraftBlock) => facts.scope.sequences.get(spine.block(b.key)!.sequence) ?? null;
  const sequences = [...new Set(blocks.map(sequenceOf))];
  return {
    blocks,
    visualBlocks,
    sequences,
    sequence: blocks[0] ? sequenceOf(blocks[0]) : null,
    narrationClasses: [...new Set(blocks.map((b) => b.infoClass))],
    beatBases: beatBases(facts.scope, blocks),
    subjects: shot.subjects.flatMap((s) => {
      const x = subjects.get(s.subjectKey);
      return x ? [{ key: s.subjectKey, spec: x.spec, detail: s.detail }] : [];
    }),
    claims: claimFacts(facts.scope, shot.claims),
  };
}

export interface CheckOptions {
  /** At the project STORYBOARD gate: a PARTIAL version or an incomplete assembly blocks. */
  gate?: boolean;
}

/** The version's QA (§2.10), as saved and live: STALE_* findings are added by the stale evaluator. */
export function checkStoryboard(p: PlannedStoryboard, facts: StoryboardFacts, o: CheckOptions = {}): StoryboardQaFinding[] {
  const out: StoryboardQaFinding[] = [];
  const subjects = new Map(p.subjects.map((s) => [s.key, s]));
  structure(p, facts, out);
  for (const shot of p.shots) if (!shot.unplanned) shotRules(shot, p, facts, subjects, out);
  for (const s of p.subjects) subjectRules(s, facts, out);
  labels(p, facts, subjects, out);
  narration(p, facts, o, out);
  warnings(p, facts, subjects, out);
  return out;
}

// ── Timeline and structure ───────────────────────────────────────────────────

function structure(p: PlannedStoryboard, facts: StoryboardFacts, out: StoryboardQaFinding[]): void {
  const spine = facts.spine;
  const total = spine.totalDurationMs;
  for (const s of p.shots) {
    if (s.unplanned) out.push(finding('SHOT_UNPLANNED', s.key, `${s.key} covers beat ${s.beatKey}, whose plan could not be made valid: edit or regenerate the beat`));
    else {
      if (!s.treatment) out.push(finding('TREATMENT_MISSING', s.key, `${s.key} has no treatment`));
      if (!s.infoClass) out.push(finding('INFO_CLASS_MISSING', s.key, `${s.key} has no information class`));
      if (!s.asset) out.push(finding('ASSET_REQUIREMENT_MISSING', s.key, `${s.key} has no asset requirement`));
      else if (s.treatment && DATA_TREATMENTS.includes(s.treatment) && !s.direction.dataSpec) out.push(finding('ASSET_REQUIREMENT_MISSING', s.key, `${s.key} is a ${s.treatment} without its data requirement (what it charts, from which claims)`));
    }
    const silence = s.silenceAt ? spine.point(s.silenceAt) : undefined;
    const anchor = s.narration
      ? rangeOf(spine, s.narration)
      : s.silenceAt
        ? silence
          ? silenceInside(spine, silence, p.shots)
          : `the cut point ${s.silenceAt} is not in the narration`
        : 'it has neither narration nor a silence';
    if (typeof anchor === 'string') out.push(finding('TIMING_MISSING', s.key, `${s.key}: ${anchor}`));
    else if (s.startMs === null || s.endMs === null || !s.timing) out.push(finding('TIMING_MISSING', s.key, `${s.key} has no times`));
    else {
      const d = s.endMs - s.startMs;
      const min = minDurationMs(s.treatment);
      if (d <= 0) out.push(finding('DURATION_IMPOSSIBLE', s.key, `${s.key} ends before it starts`));
      else if (d < min) out.push(finding('DURATION_IMPOSSIBLE', s.key, `${s.key} lasts ${d} ms, under the ${min} ms minimum`));
      else if (d > SHOT_LIMITS.maxMs) out.push(finding('DURATION_IMPOSSIBLE', s.key, `${s.key} lasts ${Math.round(d / 1000)} s, over the ${SHOT_LIMITS.maxMs / 1000} s maximum`));
      if (s.startMs < 0 || s.endMs > total) out.push(finding('DURATION_IMPOSSIBLE', s.key, `${s.key} runs outside the narration (0–${total} ms)`));
    }
  }
  for (const b of p.beats) {
    const r = rangeOf(spine, b.narration);
    if (typeof r === 'string') out.push(finding('TIMING_MISSING', b.key, `${b.key}: ${r}`));
    else if (b.startMs === null || b.endMs === null) out.push(finding('TIMING_MISSING', b.key, `${b.key} has no times: ${p.shots.some((s) => s.beatKey === b.key) ? 'a shot of it is not timed' : 'it has no shots'}`));
  }

  // The visual track tiles the clock.
  const timed = p.shots.filter((s) => s.startMs !== null && s.endMs !== null).sort((a, b) => a.startMs! - b.startMs!);
  let edge = 0;
  let prev: PlannedShot | null = null;
  for (const s of timed) {
    if (s.startMs! > edge) out.push(finding('TIMELINE_GAP', s.key, `Nothing is on screen from ${edge} to ${s.startMs} ms${prev ? ` (after ${prev.key})` : ''}`));
    else if (prev && s.startMs! < edge) out.push(finding('SHOT_OVERLAP', s.key, `${s.key} starts at ${s.startMs} ms, before ${prev.key} ends (${edge} ms)`));
    edge = Math.max(edge, s.endMs!);
    prev = s;
  }
  if (edge < total) out.push(finding('TIMELINE_GAP', prev?.key ?? null, `Nothing is on screen from ${edge} to ${total} ms`));

  // Every word is supported by exactly one shot, and lies in exactly one beat: an untimed word too (all of a take without word timings).
  const n = spine.words.length;
  const shotCount = new Array<number>(n).fill(0);
  const beatCount = new Array<number>(n).fill(0);
  const beatRange = new Map<string, [number, number]>();
  for (const b of p.beats) {
    const r = rangeOf(spine, b.narration);
    if (typeof r === 'string') continue;
    beatRange.set(b.key, [r.from.position, r.to.position]);
    for (let i = r.from.position; i < r.to.position; i++) beatCount[i]!++;
  }
  const beatKeys = new Set(p.beats.map((b) => b.key));
  for (const s of p.shots) {
    if (!beatKeys.has(s.beatKey)) out.push(finding('NARRATION_UNMAPPED', s.key, `${s.key} belongs to ${s.beatKey}, which is not a beat of this version`));
    if (!s.narration) continue;
    const r = rangeOf(spine, s.narration);
    if (typeof r === 'string') continue;
    for (let i = r.from.position; i < r.to.position; i++) shotCount[i]!++;
    const br = beatRange.get(s.beatKey);
    if (br && (r.from.position < br[0] || r.to.position > br[1])) out.push(finding('NARRATION_UNMAPPED', s.key, `${s.key}'s narration (${s.narration.from}–${s.narration.to}) lies outside its beat ${s.beatKey}`));
  }
  const report = (counts: number[], what: 'shot' | 'beat') => {
    let i = 0;
    while (i < n) {
      const c = counts[i]!;
      if (c === 1) {
        i++;
        continue;
      }
      let j = i;
      while (j < n && counts[j] === c) j++;
      const a = spine.words[i]!;
      const z = spine.words[j - 1]!;
      out.push(finding('NARRATION_UNMAPPED', null, `Words ${a.blockKey}:${a.word}–${z.blockKey}:${z.word} ("${a.text} … ${z.text}") are supported by ${c === 0 ? 'no' : c} ${what}${c === 0 ? '' : 's'}`));
      i = j;
    }
  };
  report(shotCount, 'shot');
  report(beatCount, 'beat');
}

// ── Evidence, class and fiction (§2.7) ───────────────────────────────────────

/**
 * The verbs of an onlooker (SW-032): what the people of an ABSENCE shot may do on a channel with the people rule
 * while the absent act stays unseen. Read from the action's first word (after "who", "they" or an adverb), in any
 * of its forms ("stares", "staring", "stared").
 */
const ONLOOKER_VERBS = new Set([
  'look', 'stare', 'gaze', 'gape', 'watch', 'peer', 'glance', 'eye', 'point', 'gesture', 'nod', 'whisper', 'murmur', 'mutter', 'gossip', 'listen', 'wait', 'stand', 'gather', 'huddle',
  'crowd', 'linger', 'gasp', 'frown', 'shrug', 'wonder', 'search', 'mourn', 'weep', 'pray', 'kneel', 'stood', 'knelt', 'wept',
]);

/** The stems of a word as an English verb's forms ("stares" → stare, "staring" → stare, "pointed" → point, "nodding" → nod). */
function verbStems(word: string): string[] {
  const out = new Set([word]);
  for (const [end, add] of [['ing', ''], ['ing', 'e'], ['ed', ''], ['ed', 'e'], ['d', ''], ['es', ''], ['s', '']] as const) {
    if (word.length > end.length + 2 && word.endsWith(end)) {
      const stem = word.slice(0, -end.length);
      out.add(stem + add);
      // A doubled last consonant ("nodding", "nodded").
      if (!add && /([b-df-hj-np-tv-z])\1$/.test(stem)) out.add(stem.slice(0, -1));
    }
  }
  return [...out];
}

/** Whether a subject's action is an onlooker's (look, point, whisper and their like), not an act of its own. */
export function onlookerAction(action: string): boolean {
  const words = action.toLowerCase().match(/[a-z]+/g) ?? [];
  const first = words.find((w) => !['who', 'they', 'he', 'she', 'all', 'and', 'just', 'still', 'only'].includes(w) && !(w.endsWith('ly') && w.length > 4));
  return !!first && verbStems(first).some((s) => ONLOOKER_VERBS.has(s));
}

/** A figure, with the words that go with it ("39 million SEK", "$1.5 billion"). */
const FIGURE =
  String.raw`[$£€]?\d[\d,.]*(?:s|%)?(?![\w-])` +
  String.raw`(?:\s+(?:hundred|thousand|million|billion|percent|per cent|SEK|kronor|dollars|pounds|euros)\b)*`;

/** A person's face, up to three words on ("the old guard's face"); a clock or a cliff has another kind. */
const A_FACE =
  String.raw`(?:(?!(?:clock|watch|rock|cliff)\b)[\w'’-]+\s+){0,3}?` +
  String.raw`(?:faces?|expressions?|eyes|brows?|foreheads?|features)\b`;
/** Something in capitals that people read, not words read out: "reading GPS coordinates", "reads FBI files". */
const A_THING_READ = String.raw`[\s:,]+(?:GPS|CCTV|SMS|DNA|FBI|CIA|ID|TV)\s+(?!(?:on|in|over|across)\b)[a-z]`;

/** One way a plan says that its picture is read, not seen. */
interface WrittenWay {
  find: RegExp;
  /** What is found starts with the thing that carries the words, whose size and colour go with it (drawable). */
  thing?: true;
  /**
   * True: what it says runs on from there to the end of the clause. False: what follows is a picture. Not said: it
   * runs on when a quotation mark opened it, or when what follows is said to be on it.
   */
  runs?: boolean;
}
/**
 * KI-977: the ways a plan says that its picture is read, not seen: something carrying quoted words, a tag and what it
 * says, a name card, a labelled map, a scoreboard, two halves of a screen, an amount that floats. A phrase list, stated
 * as such: it finds the usual ways, warns, and never blocks. After a colon, or in capitals, no quotation marks are
 * needed: story 1 planned "a giant tag: Depot total: about 1 billion SEK". Not after "sign:" or "cards:": a man gives a
 * sign, or plays cards, and the colon says what comes of it.
 */
const WRITTEN_WAYS: readonly WrittenWay[] = [
  {
    find: /\b(?:reading|reads|titled|inscribed|headed|marked|stamped|captioned|spelling(?: out)?|with the words?)[\s:,]+["“‘']/gi,
  },
  { find: /\b(?:tag|label|sign|card|placard|banner|caption|headline)s?[\s:,]+["“‘']/gi, thing: true },
  { find: /\b(?:tags?|labels?|card|placards?|banners?|captions?|headlines?)\s*:\s*[\w$€£]/gi, thing: true, runs: true },
  {
    find: /\b(?:tag|label|sign|card|placard|banner|caption|headline)s?\s+(?:that\s+)?(?:says?|saying|reads?|reading)\s+[\w$€£]/gi,
    thing: true,
    runs: true,
  },
  { find: /\bletters\s+(?:that\s+|which\s+)?spell(?:s|ing)?\b/gi, thing: true, runs: true },
  // Words in capitals ("stamped APPROVED"), two letters or more; on a label or a tag, words with a capital. A man
  // "reading GPS coordinates" reads a thing.
  {
    find: new RegExp(
      String.raw`\b(?:(?:[Rr]eading|[Rr]eads)(?!${A_THING_READ})|[Ii]nscribed|[Hh]eaded|[Mm]arked|[Ss]tamped|` +
        String.raw`[Ss]pell(?:s|ed|ing)?(?: out)?)[\s:,]+[A-Z][A-Z0-9'’&-]+\b` +
        String.raw`(?:[\s,]+(?:(?:and|or)\s+)?[A-Z][A-Z0-9'’&-]+\b)*`,
      'g',
    ),
  },
  {
    find: /\b(?:[Tt]itled|[Cc]aptioned|[Tt]agged|[Ll]abell?ed)[\s:,]+[A-Z][\w'’&-]+(?:[\s,]+(?:(?:and|or)\s+)?[A-Z][\w'’&-]+)*/g,
  },
  { find: /\bwith the words?\s+[\w$€£]/gi, runs: true },
  // With the words said to be on it, when they are ("with 39 million written on it"). What is written across a face is
  // a feeling, a thing to draw, unless it is in capitals or quotation marks ("LIAR written on his forehead").
  {
    find: new RegExp(
      String.raw`(?:\bwith\s+(?!no\b|nothing\b)(?:(?:[\w$€£%'’-]|[.,]\d)+\s+){1,8}?)?` +
        String.raw`\bwritten\s+(?:on|across|over|above|below|under|beside)\b(?!\s+${A_FACE})`,
      'gi',
    ),
  },
  { find: /(?:["”]|\b[A-Z][A-Z0-9'’&-]+)\s+(?:is\s+)?written\s+(?:all\s+)?(?:on|across|over)\b/g },
  // An amount that is itself in the air, with its figure or without ("a number of men appear" is men).
  {
    find: new RegExp(
      String.raw`\b(?:price|amount|number|sum|total|date|year)s?(?:\s+of)?(?:\s+(?:about|almost|nearly|over))?(?:\s+${FIGURE})?` +
        String.raw`\s+(?:floats?|floating|hovers?|hovering|appears?|appearing|flash(?:es|ing)?|pops?\s+up|` +
        String.raw`in\s+(?:big|huge|large|enormous)\s+numbers)\b`,
      'gi',
    ),
    thing: true,
  },
  // Guards who arrive "in large numbers" are many guards.
  {
    find: new RegExp(
      String.raw`\b(?:(?:big|giant|huge|large|enormous|glowing|bold)\s+(?:digits?|numerals?)|` +
        String.raw`(?:(?<!\bin\s+)(?:big|huge|large|enormous)|giant|glowing|bold)\s+numbers?)\b(?!\s+of\b)`,
      'gi',
    ),
    thing: true,
  },
  { find: /\b(?:name|date|place|title|caption|text|score)[- ]?(?:card|tag|label|plate)s?\b/gi, thing: true },
  { find: /\bprice[- ]tags?\b/gi, thing: true },
  { find: /\bscore[- ]?boards?\b/gi, thing: true },
  { find: /\bsplit[- ](?:screen|stage|frame|picture)s?\b/gi, thing: true, runs: false },
  { find: /(?<!un-)\b(?:labell?ed|tagged(?!\s+along\b)|captioned)\b/gi, runs: false },
  {
    find: /\b(?:words?|text|writing|title|caption)s? on(?:[- ]| the )?screen\b|\bon[- ]?screen (?:words?|text|title|caption|label)s?\b/gi,
    thing: true,
  },
];
/**
 * The one mark a drawn page of this channel carries, however it is put: its "Illustration" label is no writing of the
 * shot's.
 */
const ILLUSTRATION_MARK =
  /(?:\b(?:labell?ed|tagged|marked|captioned|stamped|titled|reading|reads|says|saying|(?:label|tag|caption|card|stamp)\s*:)\s+)?(?:as\s+)?(?:\b(?:an?|the|small|tiny)\s+)*["“‘']?\billustration\b["”’']?(?:\s+(?:label|tag|mark|caption|card|stamp)s?\b)?/gi;
/**
 * Said just before it, in the same clause: the writing is not there ("no name cards", "a blank card", "never
 * labelled").
 */
const NOT_WRITTEN = /\b(?:no|not|nothing|never|nor|without|blank|empty|unmarked|instead of|rather than)\b(?:\s+[\w'’-]+){0,3}\s*$/i;

/** Said just after the thing: what is on it follows, in words. */
const SAYS_WHAT = /^\s*(?::|(?:that\s+)?(?:says?|saying|reads?|reading)\b)/i;
/**
 * Said just after the thing: what is on it follows, or what is seen with it, and code cannot tell which: "a scoreboard
 * with two rows" is writing, "a title card with the helicopter on the roof" a picture. Words after a colon in it are
 * writing.
 */
const HOLDS_WHAT = /^\s*(?:with|showing)\b/i;
/** The end of a clause; a point in a figure ("1.5 million") ends none. */
const CLAUSE_END = /[.;](?=\s|$)|\n|$/;

/** Where the words of a written device end, from the end of what was found of it. */
function wordsEnd(t: string, at: number, found: string, runs: boolean | undefined): number {
  const rest = t.slice(at);
  const clause = at + rest.search(CLAUSE_END);
  const closing = /["“]$/.test(found) ? /["“”]/ : /[‘']$/.test(found) ? /['’](?!\w)/ : null;
  if (closing) {
    const end = rest.search(closing);
    return end < 0 ? clause : at + end + 1;
  }
  const follows = SAYS_WHAT.test(rest) || HOLDS_WHAT.test(rest);
  return runs === true || (runs === undefined && follows) ? clause : at;
}

/** A stretch of a text that is writing; `thing`: it starts with the thing that carries it. */
type Written = { from: number; to: number; thing: boolean };

/**
 * The writing a text plans in the picture, in the order of the ways above. `sure`: only what is surely writing, so not
 * what a card is "with" or "showing" (HOLDS_WHAT).
 */
function writings(t: string, sure = false): Written[] {
  return WRITTEN_WAYS.flatMap(({ find, thing, runs }) =>
    [...t.matchAll(find)]
      .filter((m) => !NOT_WRITTEN.test(t.slice(0, m.index).split(/[.;:,!?()\n]/).at(-1)!))
      .flatMap((m): Written[] => {
        const end = m.index + m[0].length;
        const to = wordsEnd(t, end, m[0], runs);
        const whole = { from: m.index, to, thing: thing === true };
        const quoted = /["“‘']$/.test(m[0]);
        if (!sure || quoted || runs !== undefined || !HOLDS_WHAT.test(t.slice(end))) return [whole];
        const colon = t.slice(end, to).indexOf(':');
        return [{ ...whole, to: end }, ...(colon < 0 ? [] : [{ from: end + colon, to, thing: false }])];
      }),
  );
}

/** The words of a text that plan writing in the picture, as found and clipped; null: none. */
export function writtenDevice(text: string): string | null {
  const t = text.replace(ILLUSTRATION_MARK, ' ');
  const first = writings(t)[0];
  if (!first) return null;
  const rest = t.slice(first.from).split('\n')[0]!.trim();
  return rest.length > 60 ? `${rest.slice(0, 60).replace(/\s+\S*$/, '')}…` : rest;
}

/** How the thing that carries the words looks, said just before it ("a giant" tag): it goes with the words. */
const CARRIER_LOOK = new RegExp(
  String.raw`(?:\b(?:an?|the|one|two|three|four|five|six|each|every|another|some|his|her|its|their)\s+)?` +
    String.raw`(?:\b(?:big|giant|huge|large|enormous|small|tiny|little|red|white|black|yellow|green|blue|gold(?:en)?|` +
    String.raw`paper|wooden|plain|bold|glowing|hand-?written|printed|single|long)\s+)*$`,
  'i',
);
/** What a map is of: people tell what it says here, so a place named as its subject only is no place to draw. */
const MAP_OF = new RegExp(
  String.raw`\bmaps?\s+of\s+(?:(?!(?:showing|with|where|on|in|at|and|that|as|from|under|behind|beside|held|pinned|spread)\b)` +
    String.raw`[\w'’-]+\s*){1,5}`,
  'gi',
);

/**
 * KI-977: what a text asks to be drawn, once the writing it plans, and what a map in it is of, are taken out. `sure`:
 * only what is surely writing is taken out (writings).
 */
export function drawable(text: string, sure = false): string {
  const t = text.replace(ILLUSTRATION_MARK, ' ');
  let out = '';
  let at = 0;
  for (const w of writings(t, sure).sort((a, b) => a.from - b.from)) {
    const from = w.thing ? t.slice(0, w.from).search(CARRIER_LOOK) : w.from;
    // A comma where something went: the words on either side of it say nothing of one another.
    if (from > at) out += `${t.slice(at, from)}, `;
    at = Math.max(at, w.to);
  }
  return `${out}${t.slice(at)}`.replace(MAP_OF, 'map ');
}

/** Whether a declared device really shows in the shot (rule 11), and why not. */
export function deviceRealized(shot: PlannedShot, ctx: ShotContext, p: PlannedStoryboard, facts: StoryboardFacts): string | null {
  const d = shot.direction.uncertaintyDevice;
  const uncertainDepicts = [...ctx.claims.filter((c) => c.role === 'DEPICTS'), ...shownFacts(facts.scope, shot.direction)].filter((c, i, all) => c.claim?.verdict !== 'ESTABLISHED' && all.findIndex((x) => x.key === c.key) === i);
  switch (d) {
    case 'NONE':
      return null;
    case 'SOURCE_SHOWN':
      return ctx.claims.some((c) => c.role === 'SHOWS_SOURCE' && c.sources.length > 0) ? null : 'no SHOWS_SOURCE claim with a traceable source';
    case 'COMPETING_VERSIONS': {
      const beatClaims = new Set(p.shots.filter((s) => s.beatKey === shot.beatKey).flatMap((s) => s.claims.filter((c) => c.role === 'DEPICTS' || c.role === 'SHOWS_SOURCE').map((c) => c.claimKey)));
      const caption = shot.direction.overlays.some((o) => o.kind === 'CAPTION' && o.claimKeys.length >= 2);
      if (beatClaims.size >= 2 || caption) return null;
      // A channel that marks in words (SW-039) draws no caption: the words heard over the shot saying the accounts
      // differ are the other version (KI-596), as the words are a legend's label.
      if (facts.spoken) {
        const missing = spokenMarkingMissing(wordsHeardOver(facts.spine, shot), 'versions');
        return missing ? `the beat shows only one account, and ${missing}` : null;
      }
      return 'the beat shows only one account, and no caption names two';
    }
    case 'LABELLED_LEGEND':
      // A channel that marks in words (SW-039) draws no label: the words heard over the shot are the marking, and nothing
      // stands in for them (a caption is not drawn on a stage scene, KI-450).
      if (facts.spoken) return spokenMarkingMissing(wordsHeardOver(facts.spine, shot), 'legend');
      return shot.direction.overlays.some((o) => o.kind === 'RECONSTRUCTION_LABEL' || o.kind === 'CAPTION') ? null : 'no reconstruction label or caption';
    case 'STYLISED_UNREAL': {
      const realism = shot.direction.styleOverrides.realism ?? facts.profile.effective.realism;
      return UNREAL_REALISMS.includes(realism) ? null : `the look is ${realism.toLowerCase()}, not plainly unreal`;
    }
    case 'ABSENCE': {
      if (!facts.people) return ctx.subjects.some((s) => s.detail.action.trim()) ? `${ctx.subjects.find((s) => s.detail.action.trim())!.key} performs an action on screen` : null;
      // Behind the people rule (SW-032, KI-351): the absence is told through onlookers, who may look, point or whisper; any other act on screen is still refused.
      const actor = ctx.subjects.find((s) => s.detail.action.trim() && !onlookerAction(s.detail.action));
      return actor ? `${actor.key} performs an action on screen ("${actor.detail.action.trim()}"): with ABSENCE only onlookers act, looking, pointing or whispering at what is missing` : null;
    }
    case 'NARRATOR_LED':
      return uncertainDepicts.length ? `the picture depicts ${uncertainDepicts.map((c) => c.key).join(', ')}, which is not established` : null;
  }
}

function shotRules(shot: PlannedShot, p: PlannedStoryboard, facts: StoryboardFacts, subjects: ReadonlyMap<string, PlannedSubject>, out: StoryboardQaFinding[]): void {
  const scope = facts.scope;
  const evidence = scope.evidence;
  const ctx = shotContext(shot, facts, subjects);
  const k = shot.key;
  const cls = shot.infoClass;
  const t = shot.treatment!;
  const depiction = shot.direction.depiction;
  const device = shot.direction.uncertaintyDevice;
  const established = (c: ClaimFact) => c.claim?.verdict === 'ESTABLISHED';
  const role = (r: ClaimFact['role']) => ctx.claims.filter((c) => c.role === r);
  const keys = ctx.claims.map((c) => c.key);

  // CLAIM_INVALID: every claim known and allowed for its role; class and verdict consistent; data from its own claims.
  const invalid: string[] = [];
  const covered = coveredClaims(scope, ctx.blocks);
  const context = contextClaims(scope, ctx.blocks, ctx.sequences);
  // (A shot whose anchors do not resolve covers no narration here: TIMING_MISSING says so, and its claims are judged once it is placed.)
  const placed = ctx.blocks.length > 0;
  for (const c of ctx.claims) {
    if (!scope.claimSet.has(c.key)) invalid.push(`${c.key} is not in the approved evidence`);
    else if (placed && (c.role === 'CONTEXT' || c.role === 'PERIOD_BASIS' ? context : covered).has(c.key) === false) invalid.push(`${c.key} (${c.role}) is not a claim of the narration it covers`);
  }
  if (cls === 'DOCUMENTED') for (const c of role('DEPICTS')) if (!established(c)) invalid.push(`a documented shot depicts ${c.key}, which is ${c.claim?.verdict ?? 'unknown'}`);
  // What the picture's details rest on: claims of the evidence it may use, a claim basis naming one, every figure found in them.
  const shown = shownFacts(scope, shot.direction);
  for (const key of shownClaimKeys(shot.direction)) {
    if (!scope.claimSet.has(key)) invalid.push(`a detail rests on ${key}, which is not in the approved evidence`);
    else if (placed && !context.has(key)) invalid.push(`a detail rests on ${key}, which is not a claim of the narration it covers`);
  }
  if (cls === 'DOCUMENTED') for (const c of shown) if (!established(c) && !role('DEPICTS').some((x) => x.key === c.key)) invalid.push(`a documented shot shows a detail resting on ${c.key}, which is ${c.claim?.verdict ?? 'unknown'}`);
  for (const d of [...shot.direction.specifics.map((x) => ({ text: x.detail, basis: x.basis, claimKeys: x.claimKeys })), ...shot.direction.objects.map((x) => ({ text: x.name, basis: x.basis, claimKeys: x.claimKeys }))]) {
    if (d.basis !== 'CLAIM') continue;
    const known = d.claimKeys.filter((key) => scope.claimSet.has(key));
    if (known.length === 0) {
      if (d.claimKeys.length === 0) invalid.push(`"${d.text}" rests on a claim but names none`);
      continue;
    }
    const check = checkFigures([d.text], known, evidence, { strictYears: true, linkFrom: [] });
    if (check.unsupported.length || check.links.length) invalid.push(`${[...check.unsupported, ...check.links.map((l) => l.figure)].join(', ')} in "${d.text}" is not in ${known.join(', ')}`);
  }
  const rule = cls ? TREATMENT_CLASS_RULES[t][cls] : null;
  if (rule?.condition === 'NO_DEPICTS' && role('DEPICTS').length) invalid.push(`a ${t} illustrates, it does not depict ${role('DEPICTS').map((c) => c.key).join(', ')}: cite it as context`);
  for (const item of shot.direction.dataSpec?.items ?? []) {
    if (!keys.includes(item.claimKey)) {
      invalid.push(`the data cites ${item.claimKey}, which the shot does not rest on`);
      continue;
    }
    const figures = [item.figure, item.date].filter((x): x is string => !!x);
    const check = figures.length ? checkFigures(figures, [item.claimKey], evidence, { strictYears: true, linkFrom: [] }) : null;
    if (check && (check.unsupported.length || check.links.length)) invalid.push(`${[...check.unsupported, ...check.links.map((l) => l.figure)].join(', ')} is not in ${item.claimKey}`);
    if (item.place && !checkPerson(item.place, [item.claimKey], evidence, { linkFrom: [] }).grounded) invalid.push(`the place "${item.place}" is not in ${item.claimKey}`);
  }
  if (invalid.length) out.push(finding('CLAIM_INVALID', k, `${k}: ${invalid.join('; ')}`));

  // EVIDENCE_MISSING: a factual visual rests on traceable evidence, and every claim it depicts is traceable.
  const factualRoles = ctx.claims.filter((c) => c.role === 'DEPICTS' || c.role === 'SHOWS_SOURCE' || c.role === 'DATA');
  const factual = (cls === 'DOCUMENTED' || cls === 'RECONSTRUCTION' || cls === 'UNCERTAIN') && (depiction === 'RECORD' || depiction === 'RECONSTRUCTED' || depiction === 'DATA');
  if (factual || factualRoles.length) {
    const relevant = factualRoles.length ? factualRoles : ctx.claims;
    const untraced = role('DEPICTS').filter((c) => c.sources.length === 0);
    if (relevant.length === 0) out.push(finding('EVIDENCE_MISSING', k, `${k} shows ${depiction.toLowerCase()} material as ${cls?.toLowerCase()} but rests on no claim`));
    else if (!relevant.some((c) => c.sources.length > 0)) out.push(finding('EVIDENCE_MISSING', k, `${k}: none of ${relevant.map((c) => c.key).join(', ')} has a retrieved source with a verified quote`));
    else if (untraced.length) out.push(finding('EVIDENCE_MISSING', k, `${k} depicts ${untraced.map((c) => c.key).join(', ')}, with no retrieved source with a verified quote`));
  }

  // The class matrix: cells it refuses, and the conditions of the others.
  const uncertain: string[] = [];
  if (rule && !rule.allowed) {
    if (cls === 'FICTION') out.push(finding('FICTION_WITH_FACTS', k, `${k}: a fictional device is never shown as ${t}`));
    else out.push(finding('EVIDENCE_MISSING', k, `${k}: a ${t} asserts a record, data or a likeness, but the shot rests on no claim (${cls})`));
  }
  const captioned = shot.direction.overlays.some((o) => o.kind === 'CAPTION');
  if (rule?.condition === 'VISIBLE_DEVICE' && !visible(device)) uncertain.push(`a ${t} of uncertain material needs a visible device (${device === 'NONE' ? 'none' : 'narrator-led is not one'})`);
  if (rule?.condition === 'UNCERTAINTY_MARKED' && device === 'NONE') {
    // A channel that marks in words (SW-039) draws no label: the words heard over the shot are the marking, and nothing
    // stands in for them (a caption is not drawn on a stage scene, KI-450).
    if (facts.spoken) {
      const missing = spokenMarkingMissing(wordsHeardOver(facts.spine, shot), 'uncertain');
      if (missing) uncertain.push(`a ${t} of uncertain material marks what is uncertain (a device, or the words over it): ${missing}`);
    } else if (!captioned && !shot.direction.overlays.some((o) => o.kind === 'RECONSTRUCTION_LABEL')) uncertain.push(`a ${t} of uncertain material marks what is uncertain (a device or a caption)`);
  }
  // KI-977: a channel that marks in words draws no caption, so the hedge heard over a chart or a map marks its data
  // too.
  const hedgeHeard = facts.spoken === true && spokenMarkingMissing(wordsHeardOver(facts.spine, shot), 'uncertain') === null;
  if (rule?.condition === 'HEDGED_DATA') {
    const weak = role('DATA').filter((c) => c.claim?.verdict !== 'ESTABLISHED' && c.claim?.verdict !== 'PROBABLE');
    if (weak.length) uncertain.push(`reconstructed data rests on ${weak.map((c) => `${c.key} (${c.claim?.verdict})`).join(', ')}`);
    if (!captioned && device === 'NONE' && !hedgeHeard) uncertain.push(`reconstructed data needs a hedged caption${facts.spoken ? ', or words over it that say it is uncertain' : ''}`);
  }
  if (rule?.condition === 'RANGES_CAPTIONED' && !captioned && !hedgeHeard) uncertain.push(`uncertain data shows its ranges or competing series with a caption${facts.spoken ? ', or has words over it that say it is uncertain' : ''}`);
  // Rule 6: a disputed or unconfirmed event is never plain footage.
  const unrealized = deviceRealized(shot, ctx, p, facts);
  if (depiction === 'RECONSTRUCTED') {
    const depicted = role('DEPICTS');
    for (const c of [...depicted, ...shown.filter((x) => !depicted.some((y) => y.key === x.key))]) {
      if (!c.presentation || c.presentation === 'STATE') continue;
      const fits = DEVICES_FOR[c.presentation];
      const ok = fits === 'VISIBLE' ? visible(device) || cls === 'RECONSTRUCTION' : fits.includes(device);
      const how = depicted.includes(c) ? 'depicts' : 'shows a detail resting on';
      if (!ok) uncertain.push(`it ${how} ${c.key} (${c.claim?.verdict}, ${c.presentation}) with ${device === 'NONE' ? 'no device' : device}${fits === 'VISIBLE' ? '' : `: use ${fits.join(', ')}`}`);
    }
  }
  if (uncertain.length) out.push(finding('UNCERTAIN_AS_FACT', k, `${k}: ${uncertain.join('; ')}`));
  if (unrealized) out.push(finding('DEVICE_UNREALIZED', k, `${k} declares ${device}, but ${unrealized}`));

  // Rule 1: records are sourced, never generated.
  if (RECORD_TREATMENTS.includes(t) && shot.method && !SOURCING_METHODS.includes(shot.method)) out.push(finding('GENERATED_RECORD', k, `${k}: a ${t} is a record and is only ever sourced, never made by ${shot.method}`));
  else if (t === 'DOCUMENT_ANIMATION' && !ctx.claims.some((c) => c.role === 'SHOWS_SOURCE' && c.sources.length > 0)) out.push(finding('GENERATED_RECORD', k, `${k}: a document animation shows a sourced document (a SHOWS_SOURCE claim with a traceable source); otherwise it would be an invented one`));

  // Rules 2, 3, 5: fiction placement and interaction; likeness.
  const fictional = ctx.subjects.filter((s) => isFictional(s.spec));
  const real = ctx.subjects.filter((s) => isReal(s.spec));
  if (fictional.length) {
    const documented = ctx.visualBlocks.filter((b) => beatBases(scope, [b]).includes('DOCUMENTED'));
    if (documented.length) out.push(finding('FICTION_IN_DOCUMENTED', k, `${k} shows ${fictional.map((s) => s.spec.name).join(', ')} while the documented narration of ${documented.map((b) => b.key).join(', ')} is heard`));
  }
  const allowed = new Set(['NONE', 'OBSERVES', 'NEAR']);
  const realKeys = new Set(real.map((s) => s.key));
  const fictionalKeys = new Set(fictional.map((s) => s.key));
  const touches: string[] = [];
  for (const s of ctx.subjects) {
    for (const i of s.detail.interactions) {
      const crossing = (fictionalKeys.has(s.key) && realKeys.has(i.withSubjectKey)) || (realKeys.has(s.key) && fictionalKeys.has(i.withSubjectKey));
      if (crossing && !allowed.has(i.kind)) touches.push(`${s.key} ${i.kind.toLowerCase().replace(/_/g, ' ')} ${i.withSubjectKey}`);
    }
    if (fictionalKeys.has(s.key) && s.detail.speaks?.kind === 'RECORDED_QUOTE') touches.push(`${s.key}, a fictional character, speaks a recorded quotation`);
  }
  if (touches.length) out.push(finding('FICTION_REAL_INTERACTION', k, `${k}: ${touches.join('; ')} — fictional characters only observe real people`));
  const likeness: string[] = [];
  const unidentified: string[] = [];
  const generated = shot.method !== null && GENERATIVE_METHODS.includes(shot.method);
  for (const s of real.filter((x) => x.spec.castKind === 'REAL_PERSON')) {
    if (s.detail.likeness === 'GENERATED_LIKENESS') likeness.push(`${s.spec.name} is given a generated likeness`);
    else if (s.detail.likeness === 'DOCUMENTED_LIKENESS' && generated) likeness.push(`${s.spec.name}'s documented likeness would be generated by ${shot.method}`);
    else if (rule?.condition === 'DOCUMENTED_LIKENESS' && !(s.detail.likeness === 'DOCUMENTED_LIKENESS' && shot.method !== null && SOURCING_METHODS.includes(shot.method))) likeness.push(`a documented portrait of ${s.spec.name} is a sourced, documented likeness`);
    else if (rule?.condition === 'NON_IDENTIFYING' && s.detail.likeness === 'DOCUMENTED_LIKENESS') unidentified.push(s.spec.name);
  }
  const ways = facts.profile.effective.archival === 'NEVER' ? 'a silhouette or a period-generic figure (the visual profile never uses archival material, so never a sourced likeness)' : 'a sourced likeness, a silhouette or a period-generic figure';
  if (likeness.length) out.push(finding('REAL_LIKENESS', k, `${k}: ${likeness.join('; ')} — show a real person through ${ways}`));
  // The matrix's non-identifying cells: there a real person appears unidentified, not even by a sourced likeness.
  if (unidentified.length) out.push(finding('REAL_LIKENESS', k, `${k}: a ${t.toLowerCase().replace(/_/g, ' ')} of ${cls!.toLowerCase()} material shows ${unidentified.join(', ')} only unidentified (a silhouette or a period-generic figure), not by a documented likeness`));

  // Rule 7: fiction carries no facts.
  if (cls === 'FICTION') {
    const facts7 = ctx.claims.filter((c) => c.role !== 'CONTEXT' && c.role !== 'PERIOD_BASIS');
    if (facts7.length) out.push(finding('FICTION_WITH_FACTS', k, `${k} is a fictional device but ${facts7.map((c) => `${c.role.toLowerCase().replace(/_/g, ' ')} ${c.key}`).join(', ')}: fiction carries only context`));
  }

  // Rule 8: invented details in a documented shot.
  const invented = [...shot.direction.specifics, ...shot.direction.objects].filter((d) => d.basis === 'INVENTED').map((d) => ('detail' in d ? d.detail : d.name));
  if (cls === 'DOCUMENTED' && invented.length) out.push(finding('INVENTED_DETAIL_DOCUMENTED', k, `${k} is documented but invents ${invented.map((x) => `"${x}"`).join(', ')}`));

  // Rule 9: overlays rest on the setting or the evidence.
  const setting = ctx.sequence?.setting;
  const overlayKeys = (keysOf: readonly string[]) => [...new Set([...keysOf, ...keys])];
  const unsupported: string[] = [];
  for (const ov of shot.direction.overlays) {
    if (ov.kind === 'DATE_STAMP') {
      const documented = !!setting && inDocumented(ov.text, setting.date);
      const figures = extractFigures(ov.text);
      const fromClaims = figures.length > 0 && (() => {
        const c = checkFigures([ov.text], overlayKeys(ov.claimKeys), evidence, { strictYears: true, linkFrom: [] });
        return c.unsupported.length === 0 && c.links.length === 0;
      })();
      if (!documented && !fromClaims) unsupported.push(`the date "${ov.text}" is neither a documented setting nor in its claims`);
    } else if (ov.kind === 'LOCATION_STAMP') {
      const documented = !!setting && inDocumented(ov.text, setting.location);
      if (!documented && !checkPerson(ov.text, overlayKeys(ov.claimKeys), evidence, { linkFrom: [] }).grounded) unsupported.push(`the place "${ov.text}" is neither a documented setting nor in its claims`);
    } else if (ov.kind === 'QUOTE') {
      const quoted = ov.text.replace(/^["“'‘]|["”'’]$/g, '');
      if (!overlayKeys(ov.claimKeys).some((key) => evidence.verifiedQuotes(key).some((q) => quoteFoundIn(quoted, q)))) unsupported.push(`"${ov.text}" is not a verified quotation of its claims`);
    }
  }
  if (unsupported.length) out.push(finding('OVERLAY_UNSUPPORTED', k, `${k}: ${unsupported.join('; ')}`));
}

function subjectRules(s: PlannedSubject, facts: StoryboardFacts, out: StoryboardQaFinding[]): void {
  const cast = s.spec.castId ? facts.scope.cast.get(s.spec.castId) : undefined;
  if (s.spec.kind === 'CHARACTER' && !s.spec.castId && !s.spec.anonymous) out.push(finding('INVENTED_CHARACTER', s.key, `${s.key} "${s.spec.name}" is a named character the architecture does not have: use a cast member or an unnamed figure`));
  if (s.spec.castId && !cast) out.push(finding('CONTINUITY_INVALID', s.key, `${s.key}: the cast id "${s.spec.castId}" is not in the architecture`));
  else if (cast) {
    if (cast.fictional !== isFictional(s.spec)) out.push(finding('CONTINUITY_INVALID', s.key, `${s.key}: ${cast.member.name} is ${cast.fictional ? 'a fictional device' : 'a real cast member'}, but the subject is described as ${isFictional(s.spec) ? 'fictional' : 'real'}`));
    if (s.spec.castKind !== cast.member.kind) out.push(finding('CONTINUITY_INVALID', s.key, `${s.key}: ${cast.member.name} is ${cast.member.kind}, not ${s.spec.castKind ?? 'unknown'}`));
  }
}

/**
 * FICTION_LABEL_MISSING: a block whose script promised an on-screen label for its fictional device has a labelled shot;
 * on a channel that marks in words (SW-039), a shot over it whose words say the device is imagined.
 */
function labels(p: PlannedStoryboard, facts: StoryboardFacts, subjects: ReadonlyMap<string, PlannedSubject>, out: StoryboardQaFinding[]): void {
  for (const b of facts.spine.blocks) {
    if (!labelObligation(b.block)) continue;
    const covering = p.shots.filter((s) => shotContext(s, facts, subjects).blocks.some((x) => x.key === b.key) && s.narration);
    if (!covering.length) continue;
    // A channel that marks in words (SW-039) draws no label: the words heard over a shot of the block say it is imagined.
    if (facts.spoken) {
      if (covering.every((s) => spokenMarkingMissing(wordsHeardOver(facts.spine, s), 'fiction') !== null)) {
        out.push(finding('FICTION_LABEL_MISSING', covering[0]!.key, `The script introduces the fictional device in ${b.key}, and the channel marks it in words (no label is drawn), but no narration over a shot of it says it is imagined or made up ("picture this", "imagine", "let's say")`));
      }
      continue;
    }
    if (!covering.some((s) => s.direction.overlays.some((o) => o.kind === 'FICTION_LABEL'))) {
      out.push(finding('FICTION_LABEL_MISSING', covering[0]!.key, `The script labels the fictional device in ${b.key} on screen, and no shot over it carries the label`));
    }
  }
}

function narration(p: PlannedStoryboard, facts: StoryboardFacts, o: CheckOptions, out: StoryboardQaFinding[]): void {
  const n = facts.spine.narration;
  const mock = n.takes.filter((t) => t.mock);
  if (mock.length) out.push(finding('MOCK_NARRATION', null, `${mock.length} of ${n.takes.length} takes are mock audio or mock timings: never acceptable for approval`));
  if (o.gate && (facts.scopeKind === 'PARTIAL' || !n.assembly.complete)) out.push(finding('SCOPE_INCOMPLETE', null, facts.scopeKind === 'PARTIAL' ? 'A preview of part of the script cannot pass the storyboard gate' : 'The assembly does not narrate the whole script'));
  if (facts.narrationApproval === 'UNREVIEWED') {
    const approved = n.takes.filter((t) => t.status === 'APPROVED').length;
    out.push(finding('PROVISIONAL_TIMING', null, `Provisional timing: takes ${approved}/${n.takes.length} approved (approving the version needs them all)`));
  }
  for (const id of facts.spine.unalignedTakes) {
    const entry = n.entries.find((e) => e.generationId === id);
    out.push(finding('UNALIGNED_TAKE', null, `Clip ${(entry?.chunkIndex ?? 0) + 1} has no word timings: only its edges can be cuts`));
  }
  if (facts.scopeKind === 'PARTIAL') out.push(finding('SCOPE_PARTIAL', null, `A preview of ${facts.spine.blocks.length} of ${facts.spine.blocks.length + facts.spine.outOfScope.length} script blocks (the narrated ones)`));
  const keys = new Set([...p.shots.map((x) => x.key), ...p.beats.map((x) => x.key), ...p.subjects.map((x) => x.key)]);
  for (const d of droppedReferences(p.normalization)) out.push(finding('MODEL_REFERENCE_DROPPED', d.ref && keys.has(d.ref) ? d.ref : null, d.detail));
}

// ── Warnings for a person to weigh ───────────────────────────────────────────

function warnings(p: PlannedStoryboard, facts: StoryboardFacts, subjects: ReadonlyMap<string, PlannedSubject>, out: StoryboardQaFinding[]): void {
  const scope = facts.scope;
  const profile = facts.profile.effective;
  out.push(...rhythmFindings(p.shots, p.beats, facts, profile));

  // Cost.
  const ceiling = profile.costCeilingUsd;
  if (ceiling.total !== null && p.costs.totalUsd !== null && p.costs.totalUsd > ceiling.total) out.push(finding('COST_HIGH', null, `The forecast is $${p.costs.totalUsd.toFixed(2)}, over the profile's ceiling of $${ceiling.total.toFixed(2)}`));
  if (ceiling.perFinishedMinute !== null && p.costs.perFinishedMinute !== null && p.costs.perFinishedMinute > ceiling.perFinishedMinute) {
    out.push(finding('COST_HIGH', null, `The forecast is $${p.costs.perFinishedMinute.toFixed(2)} a finished minute, over the profile's ceiling of $${ceiling.perFinishedMinute.toFixed(2)}`));
  }
  if (p.costs.unpricedShots > 0) out.push(finding('COST_UNPRICED', null, `${p.costs.unpricedShots} of ${p.shots.length} shots have no verified price: the total covers the rest only`));

  // Continuity.
  for (const s of p.subjects) {
    if (s.appearances.length >= 2 && s.spec.referenceAsset.required) out.push(finding('CONTINUITY_RISK', s.key, `Requires ${s.spec.name} continuity asset: it appears in ${s.appearances.join(', ')} and no reference exists yet`));
    // NONE shows no face (hands, a back, an object): it cannot contradict a face shown elsewhere.
    const modes = new Set(p.shots.flatMap((x) => x.subjects.filter((y) => y.subjectKey === s.key && y.detail.likeness !== 'NONE').map((y) => y.detail.likeness)));
    if (modes.size > 1) out.push(finding('CONTINUITY_RISK', s.key, `${s.spec.name} is shown with different likenesses (${[...modes].join(', ')})`));
  }
  for (const b of p.beats) {
    const seqs = [...new Set(b.blocks.map((r) => facts.spine.block(r.blockKey)?.sequence))].flatMap((n) => (n !== undefined && scope.sequences.get(n) ? [scope.sequences.get(n)!] : []));
    if (seqs.length < 2) continue;
    const reconstructed = (s: StorySequenceV2) => [s.setting.location, s.setting.date, s.setting.timeOfDay].filter((f) => f.basis === 'RECONSTRUCTION').map((f) => f.value).join('|');
    if (new Set(seqs.map(reconstructed)).size > 1) out.push(finding('CONTINUITY_RISK', b.key, `${b.key} spans sequences whose reconstructed settings differ`));
  }

  // What the picture implies, beyond its evidence.
  const flat = (s: string) => normalize(s).replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();
  const anachronisms: { key: string; matches: string[]; period: string[]; date: string }[] = [];
  const castNames = new Set([...scope.cast.values()].flatMap((c) => normalize(c.member.name).split(/[^a-z0-9]+/)));
  for (const shot of p.shots) {
    if (shot.unplanned) continue;
    const ctx = shotContext(shot, facts, subjects);
    const names = new Set([...castNames, ...ctx.subjects.flatMap((s) => normalize(s.spec.name).split(/[^a-z0-9]+/))]);
    const known = { has: (w: string) => scope.known.has(w) || names.has(w) };
    const text = visibleText(shot.direction, shot.subjects.map((s) => s.detail.action));
    const implications: string[] = [];
    const invented = [...shot.direction.specifics, ...shot.direction.objects].filter((d) => d.basis === 'INVENTED').map((d) => ('detail' in d ? d.detail : d.name));
    if (shot.infoClass !== 'DOCUMENTED' && invented.length) implications.push(`invents ${invented.map((x) => `"${x}"`).join(', ')}`);
    const unknown = unknownProperNouns(text, known);
    if (unknown.length) implications.push(`names ${unknown.join(', ')}, which the evidence does not`);
    const allowedFigures = new Set([...scope.evidence.figuresFor([...ctx.claims.map((c) => c.key), ...shownClaimKeys(shot.direction)]), ...extractFigures([ctx.sequence?.setting.date.value ?? '', ctx.sequence?.setting.location.value ?? ''].join(' '))]);
    const stray = extractFigures(text).filter((f) => !allowedFigures.has(f));
    if (stray.length) implications.push(`shows ${stray.map((f) => (isYear(f) ? `the year ${f}` : f)).join(', ')}, not in its claims or setting`);
    const outsiders = scope.outsiders.filter((o) => mentionsName(text, o.name)).map((o) => o.name);
    if (outsiders.length) implications.push(`depicts ${outsiders.join(', ')}, whom the architecture leaves out`);
    // A real person named in a generated picture but not one of its subjects: nothing says how they are shown.
    if (shot.method && GENERATIVE_METHODS.includes(shot.method)) {
      const pictured = visibleText({ ...shot.direction, overlays: [] }, shot.subjects.map((s) => s.detail.action));
      const subjectCast = new Set(ctx.subjects.map((s) => s.spec.castId));
      const named = [...scope.cast.values()].filter((c) => c.member.kind === 'REAL_PERSON' && !subjectCast.has(c.member.id) && mentionsName(pictured, c.member.name)).map((c) => c.member.name);
      if (named.length) implications.push(`names ${named.join(', ')} in a generated picture without a subject saying how they are shown (a real person: a silhouette or a period-generic figure, never a generated likeness)`);
    }
    const weak = ctx.claims.filter((c) => c.role === 'DEPICTS' && c.claim?.confidence === 'LOW').map((c) => c.key);
    if (weak.length) implications.push(`depicts ${weak.join(', ')}, a low-confidence claim`);
    if (shot.treatment === 'TEXT_ON_SCREEN' && shot.infoClass === 'UNCERTAIN') {
      const worded = shot.direction.overlays.filter((o) => !o.auto && o.claimKeys.some((k) => scope.presentation.has(k)));
      if (worded.length) implications.push(`puts uncertain claims on screen: check the wording follows ${[...new Set(worded.flatMap((o) => o.claimKeys.flatMap((k) => scope.presentation.get(k)?.presentation ?? [])))].join(', ')}`);
    }
    if (implications.length) out.push(finding('VISUAL_IMPLICATION', shot.key, `${shot.key} ${implications.join('; ')}`));

    // KI-977, behind the people rule: what such a channel's stage cannot draw, or would have to make up.
    if (facts.people) {
      const d = shot.direction;
      const planned = [d.description, ...d.objects.map((x) => x.name), ...d.mustShow.map((x) => x.detail)];
      const written = [...new Set(planned.flatMap((x) => writtenDevice(x) ?? []))].map((x) => `"${x}"`).join('; ');
      if (written) {
        const instead = 'the stage draws no writing, so show the thing itself or the people telling it';
        out.push(finding('WRITTEN_DEVICE', shot.key, `${shot.key} plans written words (${written}): ${instead}`));
      }
      if (shot.treatment !== 'TRANSITION' && !ctx.subjects.some((x) => x.spec.kind === 'CHARACTER')) {
        const why = 'every shot of this channel shows people, and the stage would have to guess who stands here';
        out.push(finding('NO_PERSON_LISTED', shot.key, `${shot.key} lists no person: ${why}`));
      }
    }

    const avoid = [...shot.direction.mustAvoid.map((m) => m.text), ...inheritedMustAvoid(ctx.blocks, ctx.sequences).map((m) => m.text)];
    const matches = avoidedMatches(text, [...new Set(avoid)]);
    // Once per shot, however it is cased or punctuated: a shot never names itself among the others.
    const period = periodDetails(shot.direction, ctx.sequence).filter((d, i, all) => all.findIndex((x) => flat(x) === flat(d)) === i);
    if (matches.length || period.length) anachronisms.push({ key: shot.key, matches, period, date: ctx.sequence?.setting.date.value ?? '' });
    const framing = ctx.narrationClasses.length > 0 && ctx.narrationClasses.every((c) => c === 'FRAMING');
    if (framing && shot.treatment && FACTUAL_TREATMENTS.includes(shot.treatment) && !ctx.claims.some((c) => c.role === 'CONTEXT')) {
      out.push(finding('FRAMING_FACTUAL_VISUAL', shot.key, `${shot.key} is a ${shot.treatment} over framing narration with no context claim`));
    }
  }
  // What a shot must avoid is its own; a period detail is one check against its date however many shots show it: on the first, naming the others.
  const showing = new Map<string, string[]>();
  for (const a of anachronisms) for (const d of a.period) showing.set(`${flat(d)}\u0000${a.date}`, [...(showing.get(`${flat(d)}\u0000${a.date}`) ?? []), a.key]);
  for (const a of anachronisms) {
    const period = a.period.flatMap((d) => {
      const [first, ...others] = showing.get(`${flat(d)}\u0000${a.date}`)!;
      return first === a.key ? [others.length ? `${d}, also in ${others.join(', ')}` : d] : [];
    });
    if (!a.matches.length && !period.length) continue;
    const parts = [...(a.matches.length ? [`shows what it must avoid (${a.matches.join('; ')})`] : []), ...(period.length ? [`has period details resting on the period's look only (${period.join('; ')}) in a sequence dated ${a.date}`] : [])];
    out.push(finding('ANACHRONISM_RISK', a.key, `${a.key} ${parts.join('; ')}: check against the period`));
  }

  // Must-shows the script or the sequence asked for over these words, each asked once: a block's own over its words; a sequence's over
  // all the words that tell its claims, however many blocks tell them. One carries another when either names every content word of
  // the other (an empty or a bare "the" carries nothing); a shot carries one too when any one sentence of what it shows names every
  // content word of it, outside a negation (words spread over separate sentences name nothing). Words are all code can compare: a
  // paraphrase in other words, or words joined only by a comma, can still mislead.
  const carries = (shown: string, wanted: string) => {
    const a = avoidWords(shown);
    const b = avoidWords(wanted);
    if (!a.length) return false;
    return b.length ? b.every((w) => a.includes(w)) || a.every((w) => b.includes(w)) : flat(shown) === flat(wanted);
  };
  const shows = (shot: PlannedShot, wanted: string) => showsAll(visibleText(shot.direction, shot.subjects.map((s) => s.detail.action)), avoidWords(wanted));
  const asks = new Map<string, { detail: string; origin: 'SCRIPT' | 'SEQUENCE'; blocks: string[] }>();
  const own = (blockKey: string, detail: string) => `SCRIPT\u0000${blockKey}\u0000${flat(detail)}`;
  for (const b of facts.spine.blocks) {
    for (const m of inheritedMustShow(scope, b.block, scope.sequences.get(b.sequence) ?? null)) {
      const id = m.origin === 'SCRIPT' ? own(b.key, m.detail) : `SEQUENCE\u0000${b.sequence}\u0000${flat(m.detail)}`;
      const ask = asks.get(id) ?? { detail: m.detail, origin: m.origin, blocks: [] };
      if (!ask.blocks.includes(b.key)) ask.blocks.push(b.key);
      asks.set(id, ask);
    }
  }
  for (const ask of asks.values()) {
    // A block's own must-show of the same detail speaks for the sequence's: carried over that block, it carries the sequence's too; dropped, it is reported once.
    if (ask.origin === 'SEQUENCE' && ask.blocks.some((k) => asks.has(own(k, ask.detail)))) continue;
    const covering = p.shots.filter((s) => s.blocks.some((r) => ask.blocks.includes(r.blockKey)));
    const beat = p.beats.find((x) => x.blocks.some((r) => r.blockKey === ask.blocks[0]));
    const asked = `The ${ask.origin === 'SCRIPT' ? 'script' : 'sequence'} asks to show "${ask.detail}" over ${ask.blocks.join(', ')}`;
    if (facts.people) {
      const lost = mustShowLost(ask.detail, covering, p.subjects);
      if (lost) out.push(finding('MUST_SHOW_DROPPED', beat?.key ?? null, `${asked}; ${lost}`));
      continue;
    }
    if (covering.some((s) => s.direction.mustShow.some((x) => carries(x.detail, ask.detail)) || shows(s, ask.detail))) continue;
    out.push(finding('MUST_SHOW_DROPPED', beat?.key ?? null, `${asked}; no shot over those words names it`));
  }
}

/**
 * Words that say how a thing is put on a screen, not what is seen: a stage that draws no writing owes no one a label or
 * a card (KI-977).
 */
const PRESENTATION_WORDS = new Set(
  'label labelled labeled tag tagged card caption captioned title titled text word writing written reading reads sign stamp stamped name date legend overlay insert panel graphic infographic diagram chart graph map timeline scoreboard split screen onscreen illustration illustrated drawn cartoon animated character style stylised stylized'
    .split(' ')
    .map(stem),
);

/**
 * Words that only join a must-show's things together: a shot says them another way ("beside" a gate, "next to" it). So
 * do the words that go with an amount ("about 39 million").
 */
export const JOINING_WORDS: ReadonlySet<string> = new Set(
  (
    'beside behind near next onto into under over above below between inside outside around through across against ' +
    'along from his her their its each other another while being about almost nearly roughly exactly'
  )
    .split(' ')
    .map(stem),
);
/**
 * Words in quotation marks and figures of a must-show: writing, which the stage draws none of and the narrator says
 * (KI-977). And "in large numbers", which says how many, in words no shot need use.
 */
const SAID_NOT_SHOWN = new RegExp(
  String.raw`["“][^"“”]*["”]|(?<![\w-])${FIGURE}|\b[Ii]n\s+(?:big|huge|large|enormous)\s+numbers\b`,
  'g',
);

/**
 * KI-977: what the shots over a must-show leave out of it, in words, or null: it is carried. A block's words are
 * shared out over two to four shots, and what it asks for with them, so one shot naming every word was the wrong
 * test: 45 warnings on story 1's storyboard, nearly all of them false. Carried now: three quarters of its words
 * between the shots, two of them (or all, when there are two or fewer) in one shot, words of presentation and those
 * that only join others left out. The writing it asks for is owed by no one (drawable): the planner is told to show
 * what the words say instead, and nothing drawable left in it means nothing to miss.
 * A person, place or thing of the continuity list that it names is missed whatever the share: a small loss, but the
 * one that matters; also one a card is said to be "with" or "showing", which may be its picture, and a real person when
 * only the writing names him, since a name card stands under someone. Words are all code can compare: a paraphrase in
 * other words can still mislead.
 */
function mustShowLost(
  detail: string,
  covering: readonly PlannedShot[],
  subjects: readonly PlannedSubject[],
): string | null {
  const bySubject = new Map(subjects.map((s) => [s.key, s.spec]));
  // A shot shows the people and the place it lists by key, whatever words its description uses for them.
  const text = (s: PlannedShot) => {
    const listed = shotSubjectKeys(s).flatMap((k) => bySubject.get(k)?.name ?? []);
    return [visibleText(s.direction, s.subjects.map((x) => x.detail.action)), ...listed].join('\n');
  };
  const texts = covering.map(text);
  const asked = drawable(detail);
  const said = shownWords(asked, 2);
  // What a card is "with" or "showing" may be its picture, but not what stands there in quotation marks.
  const pictured = shownWords(drawable(detail, true).replace(SAID_NOT_SHOWN, ' '), 2);
  const names = (s: PlannedSubject, words: ReadonlySet<string>) => {
    const own = avoidWords(s.spec.name);
    return own.length > 0 && own.every((w) => words.has(w));
  };
  const asks = (s: PlannedSubject) => names(s, said) || names(s, pictured);
  const person = (s: PlannedSubject) => s.spec.castKind === 'REAL_PERSON';
  const missed = subjects.filter((s) => {
    // A map is people telling what it says here, never a thing to draw.
    if (s.spec.kind === 'MAP' || !(person(s) ? mentionsName(detail, s.spec.name) : asks(s))) return false;
    if (covering.some((x) => shotSubjectKeys(x).includes(s.key))) return false;
    return !texts.some((t) => (person(s) ? mentionsName(t, s.spec.name) : names(s, shownWords(t, 2))));
  });
  if (missed.length) return `no shot over those words shows ${[...new Set(missed.map((s) => s.spec.name))].join(', ')}`;
  const owed = (w: string) => said.has(w) && !PRESENTATION_WORDS.has(w) && !JOINING_WORDS.has(w);
  const wanted = avoidWords(asked.replace(SAID_NOT_SHOWN, ' ')).filter(owed);
  if (!wanted.length) return null;
  const { shown, most } = shownBetween(texts, wanted);
  if (shown.length >= wanted.length * CARRIED_SHARE && most >= Math.min(2, wanted.length)) return null;
  // Said back in the words it was asked in, not in the forms code compares.
  const left = [...new Set(wordTokens(detail))].filter((t) => wanted.includes(stem(t)) && !shown.includes(stem(t)));
  if (!left.length) return 'no one shot over those words shows it, only words of it here and there';
  return `the shots over those words leave out ${left.map((w) => `"${w}"`).join(', ')}`;
}
