import {
  DEFAULT_PRESENTATION_INSTRUCTION,
  FICTIONAL_CAST_KINDS,
  PRESENTATION_FOR_VERDICT,
  scriptStyleProfile,
  type ClaimPresentation,
  type ScriptStyleProfile,
  type ClaimVerdict,
  type FictionDevicePolicy,
  type InformationClass,
  type Presentation,
  type StoryArchitectureContentV2,
  type StoryBeat,
  type StoryCastMember,
  type StorySequenceV2,
} from '@docengine/core';
import { nameTokens, outsidePeople, titleWords, wordTokens, type EvidenceBase } from '@docengine/story/shared';

/**
 * What a script may tell: the approved architecture and the evidence it
 * cites. The script engine does not reinterpret the dossier — a claim the
 * architecture does not cite is outside the script's evidence boundary.
 */
export interface ScriptScope {
  architectureId: string;
  architectureVersion: number;
  architecture: StoryArchitectureContentV2;
  evidence: EvidenceBase;
  /** Every claim the architecture cites (story evidence, background, cast, presentation, visuals), dossier order. */
  claims: string[];
  claimSet: ReadonlySet<string>;
  sequences: ReadonlyMap<number, StorySequenceV2>;
  beats: ReadonlyMap<string, { beat: StoryBeat; sequence: number }>;
  cast: ReadonlyMap<string, CastInfo>;
  /** How each claim that is not ESTABLISHED must be presented (the architecture's instruction, or the default for its verdict). */
  presentation: ReadonlyMap<string, { verdict: ClaimVerdict; presentation: Presentation; instruction: string }>;
  /** Dossier people the architecture does not cite: never named in the script. */
  outsiders: { name: string; words: string[] }[];
  /** Words the evidence and the declared cast know (for unknown names), and which of them are written as names. */
  known: { has(word: string): boolean; names?(word: string): boolean };
  /** The channel's script style (DOCUMENTARY when the project has no channel): its relaxed warnings are not raised. */
  style: ScriptStyleProfile;
  /** The channel's fiction devices (its profile's narrative.fictionDevices; 'allowed' without a channel). */
  fictionDevices: FictionDevicePolicy;
  /** The script is one story of an anthology episode (its project's kind is EPISODE_STORY): it must stand on its own (rules.ts EPISODE_REFERENCE). */
  episodeStory?: boolean;
}

export interface CastInfo {
  member: StoryCastMember;
  fictional: boolean;
  /** Words that identify them in a text ("you"/"your" for the viewer's POV). */
  tokens: string[];
  /** KI-997: the ranks before their name ("Major Meredith": "major"), which name them only as "the major". */
  ranks?: string[];
}

/** Ranks and titles that are everyday words or numbers of things as well ("a major problem", "the body count"). */
const RANKS = new Set(
  (
    'major colonel general lieutenant sergeant corporal admiral commander inspector judge count countess baron ' +
    'king queen prince princess president minister senator governor professor doctor reverend'
  ).split(' '),
);
/** The ranks of a name's words: those before another word of the name ("Major Meredith", never "John Major"). */
const ranksOf = (words: readonly string[]) =>
  words.filter((w, i) => RANKS.has(w) && words.slice(i + 1).some((x) => !RANKS.has(x)));
const longWords = (m: StoryCastMember) => nameTokens(m.name).filter((w) => w.length >= 3);

/**
 * The words that identify a cast member in narration: any word of their name
 * (writers use first names as often as surnames), or "you"/"your" for the
 * viewer's POV. Groups and roles ("the florists") are identified by their last word. A rank or an office before the
 * name is not one of them: "the wheat had a major problem" is not about Major Meredith (KI-997, see ranksIn).
 */
export function castTokens(m: StoryCastMember): string[] {
  if (m.kind === 'POV_PROXY') return ['you', 'your'];
  const t = longWords(m);
  if (m.kind === 'REAL_GROUP' || m.kind === 'REAL_ROLE') return t.length ? [t.at(-1)!] : [];
  const ranks = ranksOf(t);
  return t.filter((w) => !ranks.includes(w));
}

/**
 * What a real person is called instead of their name: their rank or office ("the major"). It is no part of the name,
 * but "the judge believes none of it" still gives Judge Proefman a thought (KI-996).
 */
const ranksIn = (m: StoryCastMember): string[] =>
  m.kind === 'REAL_PERSON' ? [...new Set([...titleWords(m.name), ...ranksOf(longWords(m))])] : [];

export const castInfo = (m: StoryCastMember): CastInfo => ({
  member: m,
  fictional: FICTIONAL_CAST_KINDS.includes(m.kind),
  tokens: castTokens(m),
  ranks: ranksIn(m),
});

/** Ranks that also stand before a thing ("the major problem", "the general public"). */
const RANK_OR_KIND = new Set(['major', 'general']);
/** What follows such a rank where it is a person: the end of the clause, or what they are, do or did. */
const DOES =
  '(?=\\s*(?:[,.;:!?…—–)]|$)|[\'’]s\\b|\\s+(?:\\w{2,}ed|who|himself|herself|is|was|has|had|does|did|will|would|can|could|' +
  'never|says|said|knows|knew|thinks|thought|believes|hopes|fears|wants|feels|felt|takes|took|gives|gave|tells|told|' +
  'goes|went|comes|came|leaves|left|keeps|kept|gets|got|makes|made|finds|found|sees|saw)\\b)';
const calledBy = (rank: string, text: string) =>
  new RegExp(`\\bthe ${rank}\\b${RANK_OR_KIND.has(rank) ? DOES : ''}`, 'i').test(text);

/**
 * KI-997: is this person named in the text? By a word of their name, where the text writes it with a capital ("one
 * green field left" is not about Mr Green), or by their rank as one says it of a person ("the major").
 */
export function namedIn(text: string, c: CastInfo): boolean {
  const capitals = (s: string) => new Set(wordTokens((s.match(/\p{Lu}[\p{L}\p{N}]*/gu) ?? []).join(' ')));
  const [said, words, name] = [capitals(text), new Set(wordTokens(text)), capitals(c.member.name)];
  // A name its owner writes without a capital is any such word.
  return (
    c.tokens.some((t) => said.has(t) || (!name.has(t) && words.has(t))) ||
    (c.ranks ?? []).some((r) => calledBy(r, text))
  );
}

export function buildScope(args: { architectureId: string; architectureVersion: number; architecture: StoryArchitectureContentV2; evidence: EvidenceBase; style?: ScriptStyleProfile; fictionDevices?: FictionDevicePolicy; episodeStory?: boolean }): ScriptScope {
  const { architecture: a, evidence } = args;
  const cited = new Set<string>();
  const add = (keys: readonly string[]) => keys.forEach((k) => evidence.has(k) && cited.add(k));
  for (const m of a.cast) add(m.claimKeys);
  const beats = new Map<string, { beat: StoryBeat; sequence: number }>();
  const instructions = new Map<string, ClaimPresentation>();
  for (const s of a.sequences) {
    add(s.claimKeys);
    add(s.contextClaims.map((c) => c.claimKey));
    add(s.visual.mustShow.flatMap((m) => m.claimKeys));
    for (const p of s.presentation) {
      add([p.claimKey]);
      if (!instructions.has(p.claimKey)) instructions.set(p.claimKey, p);
    }
    for (const b of s.beats) {
      add(b.claimKeys);
      add(b.speech.flatMap((x) => (x.claimKey ? [x.claimKey] : [])));
      beats.set(b.id, { beat: b, sequence: s.number });
    }
  }
  const claims = [...evidence.claims.keys()].filter((k) => cited.has(k));
  const presentation = new Map<string, { verdict: ClaimVerdict; presentation: Presentation; instruction: string }>();
  for (const key of claims) {
    const verdict = evidence.claim(key)!.verdict;
    if (verdict === 'ESTABLISHED') continue;
    const given = instructions.get(key);
    const kind = PRESENTATION_FOR_VERDICT[verdict];
    presentation.set(key, { verdict, presentation: kind, instruction: given && given.presentation === kind ? given.instruction : DEFAULT_PRESENTATION_INSTRUCTION[kind] });
  }
  const cast = new Map<string, CastInfo>(a.cast.map((m) => [m.id, castInfo(m)]));
  const castWords = new Set(a.cast.flatMap((m) => wordTokens(m.name)));
  const dossierWords = evidence.dossierWords();
  return {
    ...args,
    style: args.style ?? scriptStyleProfile(null),
    fictionDevices: args.fictionDevices ?? 'allowed',
    claims,
    claimSet: new Set(claims),
    sequences: new Map(a.sequences.map((s) => [s.number, s])),
    beats,
    cast,
    presentation,
    outsiders: outsidePeople(evidence, claims),
    known: {
      has: (w: string) => castWords.has(w) || dossierWords.has(w),
      names: (w: string) => castWords.has(w) || dossierWords.names(w),
    },
  };
}

/** The information classes of the beats a block realises. */
export function beatClasses(scope: ScriptScope, beatIds: readonly string[]): Set<InformationClass> {
  return new Set(beatIds.flatMap((id) => {
    const b = scope.beats.get(id);
    return b ? [b.beat.basis] : [];
  }));
}

export const fictionalCast = (scope: ScriptScope) => [...scope.cast.values()].filter((c) => c.fictional);
export const realCast = (scope: ScriptScope) => [...scope.cast.values()].filter((c) => !c.fictional);
