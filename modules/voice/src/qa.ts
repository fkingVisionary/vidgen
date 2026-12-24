import { VoiceProfileRef, type NarrationAlignment, type PerformanceCheck, type SpokenForm, type VoiceQaFinding } from '@docengine/core';
import { z } from 'zod';
import { profileLabel } from './config.ts';
import { unspokenLeft } from './spoken.ts';
import { countWords } from './text.ts';

/**
 * Deterministic voice QA. Per take: audio and timestamps present and
 * complete, a plausible speaking rate, no long silences (dead air blocks),
 * spoken forms worth hearing, performance warnings. Per run: failed, rejected or unreviewed
 * takes, takes of other text, missing or duplicated chunks, stale script,
 * unresolved pronunciations, incomplete narration, current takes made with
 * another voice than their run's. BLOCKING findings stop
 * the final (VOICE gate) approval; they never hide a take from review.
 */

/** Documentary narration runs about 130–170 words a minute; far outside means truncated, garbled or padded audio. */
export const RATE_LIMITS = { warnBelow: 100, warnAbove: 200, blockBelow: 70, blockAbove: 260 } as const;
export const SILENCE_LIMITS = { leadingMs: 1200, trailingMs: 1500, insideMs: 2500 } as const;
/**
 * Dead air: silence so long that the take is not approved unheard, and a new take of the chunk is asked for (KI-915).
 * Nothing listens to a take, so this is read from its word timings: before the first timed word, after the last, or
 * between two. Inside a take it stands clear of every pause a script can ask for: a break tag is capped at 3 s
 * (voice-markup.ts) and a tag model's "[long pause]" has no stated length.
 */
export const DEAD_AIR_LIMITS = { leadingMs: 2500, trailingMs: 3000, insideMs: 5000 } as const;
/**
 * What a word with no timestamp may take of a silent stretch it lies in (a long number said in full): that much of the
 * stretch is not known to be silent, so it is never counted as dead air, and no new take is bought for it.
 */
export const UNTIMED_WORD_MS = 2000;

/**
 * Bracketed tags a text as sent opens with, before its first word: "[sighs] [weary, slow] The bulb…" has two (KI-914).
 * A tag model performs such a tag (a sigh, a breath) before it says the first word, and gives it no timestamp.
 */
function leadingTags(rendered: string): number {
  let tags = 0;
  for (let rest = rendered.trimStart(); /^\[[^\]\n]*\]/.test(rest); tags++) rest = rest.replace(/^\[[^\]\n]*\]\s*/, '');
  return tags;
}

export interface TakeQaInput {
  ref: string;
  canonical: string;
  /**
   * The text as it was sent, with the model's markup (absent: nothing but the words was sent). A tag it opens with
   * may be what is heard before the first word, so that stretch is not called dead air for it (KI-914).
   */
  renderedText?: string;
  durationMs: number | null;
  hasAudio: boolean;
  alignment: NarrationAlignment | null;
  forms: readonly SpokenForm[];
  spokenText: string;
  checks: readonly PerformanceCheck[];
  mock: boolean;
}

export function takeQa(t: TakeQaInput): VoiceQaFinding[] {
  const out: VoiceQaFinding[] = [];
  const add = (kind: VoiceQaFinding['kind'], severity: VoiceQaFinding['severity'], detail: string) => out.push({ kind, severity, ref: t.ref, detail });
  if (!t.hasAudio || !t.durationMs) add('MISSING_AUDIO', 'BLOCKING', 'The take has no stored audio');
  if (t.mock) add('MOCK_AUDIO', 'WARNING', 'MOCK audio (a beep and silence): no speech was synthesised');

  const words = countWords(t.canonical);
  // The rate is of what the voice says: "1637" is two spoken words ("sixteen thirty-seven"), "ƒ3,000" three.
  const spoken = countWords(t.spokenText) || words;
  if (!t.alignment) add('MISSING_ALIGNMENT', 'BLOCKING', 'No timestamps came back: the take cannot be placed on the narration timeline');
  else if (t.alignment.unmatchedWords > 0) {
    const share = t.alignment.unmatchedWords / Math.max(1, words);
    add('ALIGNMENT_INCOMPLETE', share > 0.1 ? 'BLOCKING' : 'WARNING', `${t.alignment.unmatchedWords} of ${words} word(s) have no timestamp${share > 0.1 ? ': words may be missing from the audio' : ''}`);
  }

  if (t.durationMs && t.alignment?.words.length) {
    const first = t.alignment.words[0]!;
    const last = t.alignment.words.at(-1)!;
    const speechMs = Math.max(1, last.endMs - first.startMs);
    const wpm = Math.round((spoken / speechMs) * 60_000);
    if (wpm < RATE_LIMITS.blockBelow || wpm > RATE_LIMITS.blockAbove) add('DURATION_ANOMALY', 'BLOCKING', `${wpm} words a minute over ${(speechMs / 1000).toFixed(1)} s: far outside narration pace — listen for missing, repeated or garbled words`);
    else if (wpm < RATE_LIMITS.warnBelow || wpm > RATE_LIMITS.warnAbove) add('DURATION_ANOMALY', 'WARNING', `${wpm} words a minute: ${wpm < RATE_LIMITS.warnBelow ? 'slow' : 'fast'} for documentary narration`);
    // `between`: the chunk's text the silence falls in. A word there with no timestamp may be what is heard: dead air
    // is what such words cannot account for. `tags`: tags sent in that stretch and performed there, counted as a word
    // each (KI-914: a take that opens on "[sighs]" is a warning, not a take to buy again, until the sigh cannot be it).
    const silence = (ms: number, where: string, warnAbove: number, deadAbove: number, between: readonly [number, number], tags = 0) => {
      if (ms <= warnAbove) return;
      const dead = ms - (countWords(t.canonical.slice(between[0], between[1])) + tags) * UNTIMED_WORD_MS > deadAbove;
      add('EXCESSIVE_SILENCE', dead ? 'BLOCKING' : 'WARNING', `${(ms / 1000).toFixed(1)} s of silence ${where}${dead ? ': dead air, the chunk needs a new take' : ''}`);
    };
    silence(first.startMs, 'before the first word', SILENCE_LIMITS.leadingMs, DEAD_AIR_LIMITS.leadingMs, [0, first.start], leadingTags(t.renderedText ?? ''));
    silence(t.durationMs - last.endMs, 'after the last word', SILENCE_LIMITS.trailingMs, DEAD_AIR_LIMITS.trailingMs, [last.end, t.canonical.length]);
    for (let i = 1; i < t.alignment.words.length; i++) {
      const before = t.alignment.words[i - 1]!;
      const word = t.alignment.words[i]!;
      silence(word.startMs - before.endMs, `before "${word.word}"`, SILENCE_LIMITS.insideMs, DEAD_AIR_LIMITS.insideMs, [before.end, word.start]);
    }
  } else if (t.durationMs && spoken) {
    const wpm = Math.round((spoken / t.durationMs) * 60_000);
    if (wpm < RATE_LIMITS.blockBelow || wpm > RATE_LIMITS.blockAbove) add('DURATION_ANOMALY', 'BLOCKING', `${wpm} words a minute (whole clip): far outside narration pace`);
  }

  for (const f of t.forms.filter((x) => x.confidence === 'MEDIUM')) add('SPOKEN_FORM_CHECK', 'WARNING', `"${f.display}" was read as "${f.spoken}" — check it`);
  const left = unspokenLeft(t.spokenText);
  if (left.length) add('SPOKEN_FORM_CHECK', 'WARNING', `left as written (no spoken form): ${left.join(', ')}`);
  for (const c of t.checks.filter((x) => x.status !== 'PASS')) add('PERFORMANCE_CHECK', c.status === 'FAIL' ? 'BLOCKING' : 'WARNING', `${c.label}: ${c.detail}`);
  return out;
}

export const blockingCount = (fs: readonly VoiceQaFinding[]) => fs.filter((f) => f.severity === 'BLOCKING').length;

/** As much of a take's stored configuration (VoiceTakeConfig) as a finding needs; a take made before saved profiles has none. */
const StoredDifference = z.object({ base: z.enum(['RUN', 'PRODUCTION']), override: z.unknown().nullable(), profile: VoiceProfileRef, differs: z.array(z.string()), identityDiffers: z.boolean() });

/**
 * A WARNING per chunk whose current take was made with another voice than
 * its run's (the production profile, or a temporary override of a provider
 * setting), from what the take stored when it was asked for. Performance
 * differences (strategy, context, rules) are per-take choices, not findings.
 */
export function configurationFindings(chunks: readonly { chunkIndex: number; current: { generation: number; config: unknown } | null }[]): VoiceQaFinding[] {
  const out: VoiceQaFinding[] = [];
  for (const c of chunks) {
    const stored = StoredDifference.safeParse(c.current?.config ?? null);
    if (!c.current || !stored.success || !stored.data.identityDiffers) continue;
    const t = stored.data;
    const made = t.base === 'PRODUCTION' ? `the production profile ${profileLabel(t.profile)}${t.override ? ' with a temporary override' : ''}` : 'a temporary override';
    out.push({ kind: 'CONFIGURATION_DIFFERS', severity: 'WARNING', ref: `#${c.chunkIndex + 1}`, detail: `Chunk ${c.chunkIndex + 1}'s take ${c.current.generation} was made with ${made}: ${t.differs.join(', ')}` });
  }
  return out;
}
