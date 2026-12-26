import type { StoryboardFindingKind, StoryboardQaFinding } from './contracts/storyboard.ts';
import {
  CAST_KINDS,
  CLAIM_VERDICTS,
  LIKENESS_MODES,
  PRESENTATIONS,
  PRODUCTION_METHODS,
  SCRIPT_BLOCK_CLASSES,
  SHOT_CLAIM_ROLES,
  UNCERTAINTY_DEVICES,
  VISUAL_TREATMENTS,
  type Presentation,
} from './enums.ts';
import { STORYBOARD_FINDING_LABELS } from './labels.ts';

/**
 * What a storyboard's checks found, in words its owner reads on a phone (NS-11): a shot is "shot 12", a finding is
 * what it is, and never a key or a code. The server's refusals had these words and the Storyboard page showed the
 * codes (KI-993): they live here so that both say the same. Pure: the same finding, the same sentence.
 */

type Finding = Pick<StoryboardQaFinding, 'kind' | 'ref' | 'detail'>;

/**
 * The codes of one word a check writes into its detail ("a TIMELINE", "is now DISPUTED"). Those of several words are
 * told by their underscore.
 */
const ONE_WORD_CODES: ReadonlySet<string> = new Set(
  [
    CAST_KINDS,
    CLAIM_VERDICTS,
    LIKENESS_MODES,
    PRESENTATIONS,
    PRODUCTION_METHODS,
    SCRIPT_BLOCK_CLASSES,
    SHOT_CLAIM_ROLES,
    UNCERTAINTY_DEVICES,
    VISUAL_TREATMENTS,
  ]
    .flat()
    .filter((code) => !code.includes('_')),
);

/** A word of the narration as the checks point at it: "1.3:12", "1.3:end", or an edge of the narration. */
const WORD_AT = String.raw`(?:⟨start⟩|⟨end⟩|\d+\.\d+:(?:\d+|end))`;
const WORDS_NAMED = new RegExp(String.raw`\bWords ${WORD_AT}[–-]${WORD_AT} \("(.*?)"\)`, 'g');
const WORDS_POINTED = new RegExp(String.raw` \(${WORD_AT}(?:[–-]${WORD_AT})?\)`, 'g');

/** How a claim must be told, as the check says it: "it must be presented as PRESENT_AS_DISPUTED". */
const TOLD_AS: Record<Presentation, string> = {
  STATE: 'a fact',
  HEDGE: 'probable',
  PRESENT_AS_DISPUTED: 'disputed',
  PRESENT_AS_UNCONFIRMED: 'unconfirmed',
  INVESTIGATE_AS_MYTH: 'a myth',
};
const PRESENTED_AS = new RegExp(String.raw`\bpresented as (${PRESENTATIONS.join('|')})\b`, 'g');

const oneWord = (w: string) => (ONE_WORD_CODES.has(w) ? w.toLowerCase() : w);

/** Codes of one word, outside a quotation: what is quoted is the script's or a picture's own text. */
const plainCodes = (text: string): string =>
  text
    .split(/("[^"]*")/)
    .map((part, i) => (i % 2 ? part : part.replace(/\b[A-Z]{3,}\b/g, oneWord)))
    .join('');

/**
 * A key or a code inside a sentence, in words: "SH012" → "shot 12", "SH001–SH004" → "shots 1 to 4", "VB03" (or "beat
 * VB03") → "beat 3", "CS02" → "subject 2", "COMPETING_VERSIONS" → "competing versions". Where the words of the
 * narration are quoted, their place in the script ("1.3:4–1.3:9") is left out; on its own it told a reader nothing.
 */
export const plainKeys = (text: string): string =>
  plainCodes(
    text
      .replace(WORDS_NAMED, 'The words "$1"')
      .replace(WORDS_POINTED, '')
      .replace(PRESENTED_AS, (_, as: Presentation) => `presented as ${TOLD_AS[as]}`)
      .replace(/\b(?:shots )?SH0*(\d+)[–-]SH0*(\d+)\b/g, 'shots $1 to $2')
      .replace(/\b(?:shot )?SH0*(\d+)\b/g, 'shot $1')
      .replace(/\b(?:beat )?VB0*(\d+)\b/g, 'beat $1')
      .replace(/\b([Ee]nvironment )CS0*(\d+)\b/g, '$1(subject $2)')
      .replace(/\b(?:subject )?CS0*(\d+)\b/g, 'subject $1')
      .replace(/\b[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+\b/g, (code) => code.toLowerCase().replace(/_/g, ' ')),
  );

const lowerFirst = (s: string) => s.charAt(0).toLowerCase() + s.slice(1);
const upperFirst = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

const labelOf = (kind: StoryboardFindingKind): string => STORYBOARD_FINDING_LABELS[kind] ?? plainKeys(kind);

/**
 * The check's own detail without the key it starts with ("SH012: …", "SH012 declares …", "SH012's narration …"), as
 * the finding says that once itself.
 */
function detailOf(f: Finding): string {
  if (!f.ref || !f.detail.startsWith(f.ref)) return f.detail;
  const rest = f.detail.slice(f.ref.length);
  return /^['’]s\b/.test(rest) ? `its${rest.slice(2)}` : rest.replace(/^[\s:]+/, '');
}

/**
 * A finding as a refusal says it: where it is, what it is (its label, not its code), then what the check found. The
 * check's own detail starts with the key it is about ("SH012: …", "SH012 declares …"): that is said once, as "shot 12".
 */
export function findingWords(f: Finding): string {
  return `${f.ref ? `${plainKeys(f.ref)}, ` : ''}${lowerFirst(labelOf(f.kind))}: ${plainKeys(detailOf(f))}`;
}

/**
 * The same on the page (KI-993), in two parts so that the first can open the shot it names: "Shot 17" (null: a finding
 * of the whole storyboard), and "Beat could not be planned. It covers beat 1, whose plan could not be made valid."
 */
export function findingSaid(f: Finding): { where: string | null; what: string } {
  const detail = plainKeys(detailOf(f)).trim();
  // The detail goes on from its key ("covers beat VB01"): the place is said before, so "it" stands for it here.
  const goesOn = !!f.ref && /^[a-z]/.test(detail) && f.detail.startsWith(`${f.ref} `);
  const found = goesOn ? `It ${detail}` : upperFirst(detail);
  const end = /[.!?…]["”)]?$/.test(found) ? '' : '.';
  return { where: f.ref ? upperFirst(plainKeys(f.ref)) : null, what: `${labelOf(f.kind)}. ${found}${end}` };
}

/** The shot a finding is about, by its key, where it is about one: what the page opens. */
export const findingShot = (f: Pick<StoryboardQaFinding, 'ref'>): string | null =>
  f.ref && /^SH\d+$/.test(f.ref) ? f.ref : null;

/** Several shots by number, as one reads them out: "shot 2", "shots 2 and 4", "shots 2, 4 and 7". */
export function shotsWords(keys: readonly string[]): string {
  const numbers = keys.map((k) => plainKeys(k).replace(/^shot /, ''));
  if (numbers.length === 1) return `shot ${numbers[0]}`;
  return `shots ${numbers.slice(0, -1).join(', ')} and ${numbers.at(-1)}`;
}

/** The findings that stop an approval, counted for the owner: "5 things to put right first" (none: "nothing …"). */
export const putRightFirst = (n: number): string =>
  `${n === 0 ? 'nothing' : `${n} ${n === 1 ? 'thing' : 'things'}`} to put right first`;
