/**
 * What the pronunciation pass proposed for a name it left for the owner (KI-370), as the voice page shows it beside
 * the name: the proposed reading, how sure the pass was in plain words, and its one sentence on why. The pass stores
 * its proposal on the member project (the PRONUNCIATION_PASS event's `left[].suggestion`); nothing is shown for a name
 * it did not answer.
 */

/** How the pass proposes a name is said: the voice's own reading, a respelling spoken instead, or IPA. */
export const PROPOSAL_METHODS = ['DEFAULT', 'ALIAS', 'IPA'] as const;
export type ProposalMethod = (typeof PROPOSAL_METHODS)[number];

/** The pass's proposal for one name, as stored. */
export interface PronunciationProposal {
  method: ProposalMethod;
  /** The respelling or IPA; null for the voice's own reading. */
  pronunciation: string | null;
  /** 0 to 1, as the pass answered. */
  confidence: number;
  note: string;
}

/** The proposal on the voice page (`VoicePronunciationView.proposal`). */
export interface PronunciationProposalView extends PronunciationProposal {
  /** How the name would be said, in the owner's words ("Say it like “dye-uh-KLEE-shun”"). */
  saying: string;
  /** How sure the pass was, in the owner's words ("Fairly sure"): never the number. */
  sureness: string;
}

export const PRONUNCIATION_PROPOSAL_WORDS = {
  title: 'Suggested',
  use: 'Use this',
  using: 'Saving…',
  own: 'Or say it your own way',
  saying: {
    DEFAULT: 'Say it as it is written',
    ALIAS: 'Say it like “{text}”',
    IPA: 'Say it as these sound letters show: {text}',
  } satisfies Record<ProposalMethod, string>,
  /** From the surest down: the first whose floor the confidence reaches. */
  sureness: [
    { floor: 0.85, words: 'Sure of it' },
    { floor: 0.7, words: 'Fairly sure' },
    { floor: 0.5, words: 'Not very sure' },
    { floor: 0, words: 'Only a guess' },
  ],
} as const;

/** How sure the pass was, in plain words (a confidence that is not a number reads as a guess). */
export function pronunciationSureness(confidence: number): string {
  const w = PRONUNCIATION_PROPOSAL_WORDS.sureness;
  if (!Number.isFinite(confidence)) return w.at(-1)!.words;
  return (w.find((s) => confidence >= s.floor) ?? w.at(-1)!).words;
}

/** How the proposal would have the name said, in plain words. */
export function pronunciationSaying(p: Pick<PronunciationProposal, 'method' | 'pronunciation'>): string {
  const text = p.pronunciation?.trim() ?? '';
  if (p.method === 'DEFAULT' || !text) return PRONUNCIATION_PROPOSAL_WORDS.saying.DEFAULT;
  return PRONUNCIATION_PROPOSAL_WORDS.saying[p.method].replace('{text}', text);
}

/**
 * The proposal as the voice page shows it, or null when there is none to use: the pass did not answer, or it proposed
 * a respelling or IPA with nothing in it (the owner cannot accept an empty one).
 */
export function pronunciationProposalView(p: PronunciationProposal | null | undefined): PronunciationProposalView | null {
  if (!p || !(PROPOSAL_METHODS as readonly string[]).includes(p.method)) return null;
  const pronunciation = p.method === 'DEFAULT' ? null : p.pronunciation?.trim() || null;
  if (p.method !== 'DEFAULT' && pronunciation === null) return null;
  return { method: p.method, pronunciation, confidence: p.confidence, note: p.note.trim(), saying: pronunciationSaying({ method: p.method, pronunciation }), sureness: pronunciationSureness(p.confidence) };
}
