import {
  CHUNK_SECONDS,
  DEFAULT_VOICE_PROFILE_CONFIG,
  DirectorMark,
  PERFORMANCE_RULE_LABELS,
  PERFORMANCE_STRATEGY_LABELS,
  PRONUNCIATION_METHOD_LABELS,
  SCRIPT_TIMING,
  SENTENCE_ABBREVIATIONS,
  SUGGESTIONS_FAILED,
  VOICE_PROFILE_ORIGIN_LABELS,
  VoiceConfigOverrides,
  VoiceTakeOverride,
  isUndecidedName,
  pronunciationSaying,
  wordsForSeconds,
  type ChunkingSettings,
  type ConfigProvenance,
  type ConfigSource,
  type ContextSettings,
  type CreateVoiceRunInput,
  type EffectiveVoiceConfig,
  type PerformanceRules,
  type ProjectDetailView,
  type ProjectKind,
  type VoiceChunkView,
  type VoiceCostView,
  type VoicePlanView,
  type VoiceProductionView,
  type VoicePronunciationView,
  type ApproveAllTakesView,
  type ApprovePronunciationsInput,
  type ApprovedNamesView,
  type NarrationKeptBy,
  type OldReadingsView,
  type SuggestedNamesView,
  type UpdatePronunciationInput,
  type VoiceProfileRef,
  type VoiceProfileView,
  type VoiceQaFinding,
  type VoiceQaKind,
  type VoiceRunSummaryView,
  type VoiceSettingDescriptor,
  type VoiceSettingValue,
  type VoiceScope,
  type VoiceTakeConfigView,
  type VoiceView,
} from '@docengine/core';
import { aboutLocal, formatUsd, withLocal } from './format.ts';

/**
 * The Voice page's arithmetic, kept out of the components: chunk sizes in
 * seconds of speech, sentence numbers a director's direction addresses,
 * what a request would send and cost before it is confirmed, and how a
 * voice profile's configuration, its overrides and where each setting came
 * from read.
 */

const sized = (min: number, max: number) => ({ label: `≈${min}–${max} s`, chunking: { minWords: wordsForSeconds(min), maxWords: wordsForSeconds(max) } });
const { target, natural } = CHUNK_SECONDS;

/** Chunk sizes to choose or compare: below, at and above the target, within the natural range. */
export const CHUNK_SIZES: { label: string; chunking: ChunkingSettings }[] = [sized(natural.min, target.min), sized(target.min, target.max), sized(target.max, natural.max)];

export const NO_CONTEXT: ContextSettings = { previousChars: 0, nextChars: 0, stitch: false };
export const CONTEXTS: { label: string; context: ContextSettings }[] = [
  { label: 'Neighbouring text (a sentence or two)', context: DEFAULT_VOICE_PROFILE_CONFIG.context },
  { label: 'No context', context: NO_CONTEXT },
  { label: 'Stitched to the previous take (request ids)', context: { ...DEFAULT_VOICE_PROFILE_CONFIG.context, stitch: true } },
];

/** Seconds of speech for spoken words at the narration rate. */
export const secondsFor = (words: number) => (words * 60) / SCRIPT_TIMING.wordsPerMinute;

/** "20–30 words (≈8–12 s)" */
export const sizeLabel = (c: ChunkingSettings) => `${c.minWords}–${c.maxWords} words (≈${Math.round(secondsFor(c.minWords))}–${Math.round(secondsFor(c.maxWords))} s)`;

export const contextLabel = (c: ContextSettings) =>
  c.stitch ? 'stitched to the previous take' : c.previousChars || c.nextChars ? `neighbouring text (${c.previousChars}/${c.nextChars} chars)` : 'none';

/** Outside the range a natural thought may run to (worth a look, not an error). */
export const outsideNatural = (sec: number) => sec < natural.min || sec > natural.max;

// ── Sentences ────────────────────────────────────────────────────────────────

/** Abbreviations whose full stop does not end a sentence: the one list the narration, the captions and the renderer read (KI-916). */
const ABBREVIATIONS = SENTENCE_ABBREVIATIONS;
const CLOSERS = `"'”’)]`;

/**
 * A chunk's sentences as character ranges, numbered as a director's
 * direction counts them. The same rule as the engine's sentence splitter
 * (modules/voice text.ts), which voice-plan.test.ts and the browser check compare it against: a
 * sentence ends at . ! ? or an ellipsis followed by a capital, a digit or an
 * opening quote — not after an abbreviation or an initial — and at a line
 * break (the break between two blocks).
 */
export function sentenceSpans(text: string): { start: number; end: number }[] {
  const out: { start: number; end: number }[] = [];
  let start = skipSpace(text, 0);
  let i = start;
  while (i < text.length) {
    const ch = text[i]!;
    if (ch === '\n') {
      push(out, text, start, i);
      start = skipSpace(text, i + 1);
      i = start;
      continue;
    }
    if (ch === '.' || ch === '!' || ch === '?' || ch === '…') {
      let end = i + 1;
      while (end < text.length && (text[end] === '.' || text[end] === '!' || text[end] === '?' || text[end] === '…')) end++;
      while (end < text.length && CLOSERS.includes(text[end]!)) end++;
      const next = skipSpace(text, end);
      if (next > end && next < text.length && isSentenceEnd(text, i, end, next)) {
        push(out, text, start, end);
        start = next;
        i = next;
        continue;
      }
      i = end;
      continue;
    }
    i++;
  }
  push(out, text, start, text.length);
  return out;
}

function isSentenceEnd(text: string, at: number, end: number, next: number): boolean {
  const following = text[next]!;
  if (/\p{Ll}/u.test(following)) return false;
  if (text[at] === '.' && end === at + 1) {
    const word = /([\p{L}]+)$/u.exec(text.slice(Math.max(0, at - 12), at))?.[1] ?? '';
    if (word.length === 1 && /\p{Lu}/u.test(word)) return false;
    if (ABBREVIATIONS.has(word.toLowerCase())) return false;
  }
  return /[\p{Lu}\p{N}"'“‘(\[]/u.test(following);
}

function skipSpace(text: string, i: number): number {
  while (i < text.length && /\s/.test(text[i]!)) i++;
  return i;
}

function push(out: { start: number; end: number }[], text: string, start: number, end: number) {
  let e = end;
  while (e > start && /\s/.test(text[e - 1]!)) e--;
  if (e > start) out.push({ start, end: e });
}

export const sentencesOf = (text: string) => sentenceSpans(text).map((s) => text.slice(s.start, s.end));

/**
 * A director's directions typed one line per sentence, "sentence: emotion"
 * or "sentence: emotion, delivery", by the chunk's sentence numbers (1 to
 * `sentences`, each once). Null when a line does not read: the engine drops
 * a direction for a sentence the chunk does not have, so the take would be
 * paid for without it.
 */
export function parseDirections(text: string, sentences: number): DirectorMark[] | null {
  const marks: DirectorMark[] = [];
  for (const line of text.split('\n').map((l) => l.trim()).filter(Boolean)) {
    const m = /^(\d+)\s*:\s*([a-z][a-z \-']*)(?:,\s*([a-z][a-z \-']*))?$/.exec(line.toLowerCase());
    if (!m) return null;
    const sentence = Number(m[1]) - 1;
    if (sentence < 0 || sentence >= sentences || marks.some((x) => x.sentence === sentence)) return null;
    const mark = DirectorMark.safeParse({ sentence, emotion: m[2]!.trim(), ...(m[3] ? { delivery: m[3].trim() } : {}) });
    if (!mark.success) return null;
    marks.push(mark.data);
  }
  return marks;
}

// ── Estimates before a confirmation ──────────────────────────────────────────

export interface Estimate {
  takes: number;
  characters: number;
  /** null: no price known (unpriced, or nothing generated yet to price it from). */
  costUsd: number | null;
  mock: boolean;
}

/**
 * What new takes of these chunks would send and cost: each chunk's last
 * take sent this many characters (its text plus markup), priced at the
 * run's own rate. The server counts again when the request arrives.
 */
export function takesEstimate(chunks: readonly VoiceChunkView[], variants: number, run: Pick<VoiceRunSummaryView, 'characters'> & { cost: Pick<VoiceRunSummaryView['cost'], 'totalUsd' | 'basis'> }, mock: boolean): Estimate {
  const characters =
    variants *
    chunks.reduce((n, c) => {
      const last = c.current?.characters != null ? c.current : c.generations.find((g) => g.characters !== null);
      return n + (last?.characters ?? last?.performanceText?.length ?? c.text.length);
    }, 0);
  const rate = !mock && run.characters > 0 && run.cost.totalUsd > 0 ? run.cost.totalUsd / run.characters : null;
  return { takes: chunks.length * variants, characters, costUsd: mock ? 0 : rate === null ? null : rate * characters, mock };
}

/** The total of several plans (a comparison: every variant is generated in full). */
export function plansEstimate(plans: readonly VoicePlanView[]): Estimate {
  const mock = plans.every((p) => p.estimate.costBasis === 'MOCK');
  const priced = plans.every((p) => p.estimate.estimatedCostUsd !== null);
  return {
    takes: plans.reduce((n, p) => n + p.estimate.chunks, 0),
    characters: plans.reduce((n, p) => n + p.estimate.characters, 0),
    costUsd: mock ? 0 : priced ? plans.reduce((n, p) => n + p.estimate.estimatedCostUsd!, 0) : null,
    mock,
  };
}

export const costWords = (e: Pick<Estimate, 'costUsd' | 'mock'>) =>
  e.mock ? 'MOCK voice: no cost' : e.costUsd === null ? 'cost unknown (no price yet)' : `${withLocal(`~$${e.costUsd < 0.01 ? e.costUsd.toFixed(4) : e.costUsd.toFixed(2)}`, e.costUsd)} estimated`;

// ── Comparisons ──────────────────────────────────────────────────────────────

/**
 * The runs one comparison job made, in variant order. A job numbers its
 * runs consecutively under one experiment name; a later job of the same
 * name starts its labels again, so a repeated label starts a new group.
 */
export function experimentRuns<R extends Pick<VoiceRunSummaryView, 'number' | 'experiment' | 'variant'>>(runs: readonly R[], number: number): R[] {
  let group: R[] = [];
  for (const r of [...runs].sort((a, b) => a.number - b.number)) {
    const last = group.at(-1);
    const joins = !!r.experiment && !!last && last.experiment === r.experiment && last.number === r.number - 1 && !group.some((g) => g.variant === r.variant);
    if (!joins) {
      if (group.some((g) => g.number === number)) break;
      group = r.experiment ? [r] : [];
    } else group.push(r);
  }
  return group.some((g) => g.number === number) ? group : [];
}

// ── Costs ────────────────────────────────────────────────────────────────────

const thousands = (n: number) => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ',');

/**
 * "sent 1,577 characters · provider reported 174 (character-cost header)":
 * the characters sent are the estimate's basis; the provider's own figures
 * are shown raw under their name, never as dollars.
 */
export function costText(characters: number, reported: readonly { name: string; quantity: number }[]): string {
  const figures = reported.map((r) => `${thousands(r.quantity)} (${r.name} header)`).join(', ');
  return `sent ${thousands(characters)} character${characters === 1 ? '' : 's'} · provider reported ${figures || 'none'}`;
}

/** A take's cost: "~$0.0126 (estimated) · sent 157 characters · provider reported 17 (character-cost header)". */
export function takeCostText(c: VoiceCostView): string {
  const usd = c.actualUsd !== null ? withLocal(formatUsd(c.actualUsd), c.actualUsd) : c.estimatedUsd !== null ? withLocal(`~${formatUsd(c.estimatedUsd)}`, c.estimatedUsd) : 'unpriced';
  return `${usd}${c.basis ? ` (${c.basis.toLowerCase()})` : ''}${c.characters !== null ? ` · ${costText(c.characters, c.reported)}` : ''}`;
}

// ── Voice profiles and configuration ─────────────────────────────────────────

/** "Tulip narrator v2", or "House narrator v1 (now Classic narrator)" after the profile was renamed. */
export const profileLabel = (ref: Pick<VoiceProfileRef, 'name' | 'version' | 'familyName'>) => `${ref.name} v${ref.version}${ref.familyName && ref.familyName !== ref.name ? ` (now ${ref.familyName})` : ''}`;

/** "{project title} narrator": the name offered when a run's configuration is saved. */
export const profileNameFor = (title: string) => `${title.replace(/\s+/g, ' ').trim().slice(0, 70)} narrator`;

/**
 * A model is not sent a setting: the form's rule, which agrees with the
 * provider's sentSettings for models it knows and for models it does not
 * (those are sent every setting not listed in `except`).
 */
export const notSentTo = (d: Pick<VoiceSettingDescriptor, 'models' | 'except'>, model: string) => (d.models ? !d.models.includes(model) : !!d.except?.includes(model));

/** Why a value does not fit its setting (never clamped: the form says so and the save waits). */
export function settingProblem(d: VoiceSettingDescriptor, v: VoiceSettingValue | undefined): string | null {
  if (v === undefined) return null;
  if (d.kind === 'NUMBER') {
    if (typeof v !== 'number' || !Number.isFinite(v)) return `${d.label}: a number`;
    if ((d.min !== undefined && v < d.min) || (d.max !== undefined && v > d.max)) return `${d.label}: ${d.min ?? '…'} to ${d.max ?? '…'}`;
    return null;
  }
  if (d.kind === 'BOOLEAN') return typeof v === 'boolean' ? null : `${d.label}: on or off`;
  return typeof v === 'string' && (d.choices ?? []).some((c) => c.value === v) ? null : `${d.label}: one of ${(d.choices ?? []).map((c) => c.label).join(', ')}`;
}

const RULE_WORDS: Record<string, string> = {
  maxMarksPerChunk: 'directions per chunk',
  minWordsBetweenMarks: 'words between directions',
  directorWordsPerMark: "director's words per direction",
  resetWord: 'reset word',
  'paceSpeed.SLOW': 'slow pace speed',
  'paceSpeed.FAST': 'fast pace speed',
};
const ruleWord = (path: string) => RULE_WORDS[path] ?? (path.startsWith('emotionWords.') ? `word for ${path.slice(13).toLowerCase()}` : path.startsWith('deliveryWords.') ? `word for ${path.slice(14).replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase()}` : path);
const shown = (v: unknown): string => (v === null || v === undefined ? 'none' : typeof v === 'object' ? JSON.stringify(v) : String(v));
/** "previous 200 / next 120 chars", "none", "stitched" (as the engine's logs and labels write it). */
const contextText = (c: ContextSettings) => [c.previousChars || c.nextChars ? `previous ${c.previousChars} / next ${c.nextChars} chars` : c.stitch ? '' : 'none', c.stitch ? 'stitched' : ''].filter(Boolean).join(', ');
const flatRules = (r: Partial<PerformanceRules>): [string, unknown][] =>
  Object.entries(r).flatMap(([key, value]) => (value && typeof value === 'object' ? Object.entries(value).map(([k, v]) => [`${key}.${k}`, v] as [string, unknown]) : value === undefined ? [] : [[key, value] as [string, unknown]]));

/** "performance expressive, stability 0.3, context none", as the engine describes overrides in its logs; "none" when nothing is set. */
export function describeOverrides(o: VoiceConfigOverrides | null | undefined): string {
  if (!o) return 'none';
  const parts: string[] = [];
  if (o.strategy) parts.push(`performance ${o.strategy.toLowerCase()}`);
  if (o.chunking) parts.push(`chunk size ${o.chunking.minWords}–${o.chunking.maxWords} words`);
  if (o.context) parts.push(`context ${contextText(o.context)}`);
  if (o.numberStyle) parts.push(`number style ${o.numberStyle}`);
  for (const [path, value] of flatRules(o.performanceRules ?? {})) parts.push(`${ruleWord(path)} ${shown(value)}`);
  for (const [key, value] of Object.entries(o.providerSettings ?? {})) if (value !== undefined) parts.push(`${key} ${shown(value)}`);
  return parts.join(', ') || 'none';
}

/** Overrides as an editor holds them: a setting cleared in the form is undefined until they are sent. */
export type EditedOverrides = Omit<VoiceConfigOverrides, 'providerSettings'> & { providerSettings?: Record<string, VoiceSettingValue | undefined> };

/** Overrides with nothing left unset: no undefined values, and no empty rules or settings (what an editor sends). */
export function pruneOverrides(o: EditedOverrides): VoiceConfigOverrides {
  const out: VoiceConfigOverrides = {};
  for (const [key, value] of Object.entries(o) as [keyof VoiceConfigOverrides, unknown][]) {
    if (value === undefined) continue;
    if (key === 'performanceRules' || key === 'providerSettings') {
      const kept = Object.fromEntries(Object.entries(value as object).filter(([, v]) => v !== undefined));
      if (Object.keys(kept).length) (out as Record<string, unknown>)[key] = kept;
    } else (out as Record<string, unknown>)[key] = value;
  }
  return out;
}

export const isEmptyOverrides = (o: EditedOverrides | null | undefined) => !o || !Object.keys(pruneOverrides(o)).length;

/** JSON with every object's keys in order, so equal settings compare equal whatever order they were written in. */
const stable = (v: unknown): string => JSON.stringify(v, (_k, x: unknown) => (x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) : x));

/** The same overrides, whatever order their keys were set in (unset ones ignored). */
export const sameOverrides = (a: EditedOverrides, b: EditedOverrides) => stable(pruneOverrides(a)) === stable(pruneOverrides(b));

/**
 * Why overrides cannot be saved or sent, before the server is asked: values
 * the contract refuses (a take's chunk is its run's, so no chunk size), and
 * provider settings the provider does not describe, does not let be
 * overridden, or that do not fit.
 */
export function overrideProblems(o: EditedOverrides, settings: readonly VoiceSettingDescriptor[], scope: 'PROJECT' | 'RUN' | 'TAKE'): string[] {
  const pruned = pruneOverrides(o);
  const parsed = (scope === 'TAKE' ? VoiceTakeOverride : VoiceConfigOverrides).safeParse(pruned);
  const problems = parsed.success ? [] : parsed.error.issues.map((i) => `${i.path.join('.') || 'overrides'}: ${i.message}`);
  for (const [key, value] of Object.entries(pruned.providerSettings ?? {})) {
    const d = settings.find((x) => x.key === key);
    const problem = !d ? `${key}: not a setting of this provider` : !d.overridable ? `${d.label}: set on the profile only` : settingProblem(d, value);
    if (problem) problems.push(problem);
  }
  return problems;
}

/** A profile version as a configuration with no layers: its columns and config. */
export const versionEffective = (v: Pick<VoiceProfileView, 'config' | 'provider' | 'voiceId' | 'modelId' | 'language' | 'outputFormat'>): EffectiveVoiceConfig => ({
  ...v.config,
  provider: v.provider,
  voiceId: v.voiceId,
  model: v.modelId,
  language: v.language,
  outputFormat: v.outputFormat,
});

/** One row of a configuration table: a setting, its value, where it came from, and a note ("not sent to {model}"). */
export interface ConfigRow {
  path: string;
  label: string;
  value: string;
  source: ConfigSource;
  note: string | null;
}

/** "lowEnergy" → "low energy", "REFLECTIVE" → "reflective". */
const keyWords = (k: string) => k.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase();

const ruleValue = (key: keyof PerformanceRules, v: PerformanceRules[keyof PerformanceRules]) =>
  key === 'paceSpeed' ? `slow ${(v as PerformanceRules['paceSpeed']).SLOW} · fast ${(v as PerformanceRules['paceSpeed']).FAST}` : v && typeof v === 'object' ? Object.entries(v).map(([k, x]) => `${keyWords(k)}: ${x ?? 'none'}`).join(' · ') : String(v);

/**
 * A configuration as rows, each with where it came from (the profile unless
 * a project, run or take set it) and, for a provider setting the model does
 * not take, "not sent to {model}" (the server's `ignored` when it is known,
 * else the descriptors').
 */
export function configRows(c: EffectiveVoiceConfig, provenance: ConfigProvenance, descriptors: readonly VoiceSettingDescriptor[], ignored?: readonly string[]): ConfigRow[] {
  const row = (path: string, label: string, value: string, note: string | null = null): ConfigRow => ({ path, label, value, source: provenance[path] ?? 'PROFILE', note });
  const rules = c.pronunciation.rules;
  const keys = [...descriptors.map((d) => d.key).filter((k) => k in c.providerSettings), ...Object.keys(c.providerSettings).filter((k) => !descriptors.some((d) => d.key === k))];
  return [
    row('provider', 'Provider', c.provider),
    row('voiceId', 'Voice', c.voiceId),
    row('model', 'Model', c.model),
    row('language', 'Language', c.language),
    row('outputFormat', 'Output format', c.outputFormat),
    row('strategy', 'Performance', PERFORMANCE_STRATEGY_LABELS[c.strategy]),
    row('chunking', 'Chunk size', sizeLabel(c.chunking)),
    row('context', 'Continuity', contextLabel(c.context)),
    row('numberStyle', 'Number style', c.numberStyle === 'UK' ? 'UK ("one hundred and twenty")' : 'US ("one hundred twenty")'),
    row('pronunciation', 'Pronunciation rules', rules.length ? rules.map((r) => `${r.term} → ${r.pronunciation} (${r.method.toLowerCase()})`).join('; ') : "none (the project's approved list applies)"),
    ...(Object.keys(PERFORMANCE_RULE_LABELS) as (keyof PerformanceRules)[]).map((k) => row(`performanceRules.${k}`, PERFORMANCE_RULE_LABELS[k], ruleValue(k, c.performanceRules[k]))),
    ...keys.map((k) => {
      const d = descriptors.find((x) => x.key === k);
      const off = ignored ? ignored.includes(k) : !!d && notSentTo(d, c.model);
      return row(`providerSettings.${k}`, d?.label ?? k, shown(c.providerSettings[k]), off ? `not sent to ${c.model}` : null);
    }),
  ];
}

const chunkingText = (c: ChunkingSettings) => `${c.minWords}–${c.maxWords} words`;
/** "Haarlem (alias Harlem)", or "none" (as the engine writes a profile's rules). */
const rulesText = (r: EffectiveVoiceConfig['pronunciation']['rules']) => (r.length ? r.map((x) => `${x.term} (${x.method.toLowerCase()} ${x.pronunciation})`).join(', ') : 'none');

/**
 * What differs between two configurations, b against a, as the engine words
 * a take against its run: "stability: 0.4 (run: 0.5)". Empty when equal.
 */
export function configDifferences(a: EffectiveVoiceConfig, b: EffectiveVoiceConfig): string[] {
  const out: string[] = [];
  const add = (label: string, before: string, after: string) => {
    if (before !== after) out.push(`${label}: ${after} (run: ${before})`);
  };
  add('provider', a.provider, b.provider);
  add('voice', a.voiceId, b.voiceId);
  add('model', a.model, b.model);
  add('language', a.language, b.language);
  add('output format', a.outputFormat, b.outputFormat);
  add('performance', a.strategy.toLowerCase(), b.strategy.toLowerCase());
  add('chunk size', chunkingText(a.chunking), chunkingText(b.chunking));
  add('context', contextText(a.context), contextText(b.context));
  add('number style', a.numberStyle, b.numberStyle);
  if (stable(a.pronunciation.rules) !== stable(b.pronunciation.rules)) out.push(`pronunciation rules: ${rulesText(b.pronunciation.rules)} (run: ${rulesText(a.pronunciation.rules)})`);
  const before = new Map(flatRules(a.performanceRules));
  for (const [path, value] of flatRules(b.performanceRules)) add(ruleWord(path), shown(before.get(path)), shown(value));
  for (const key of new Set([...Object.keys(a.providerSettings), ...Object.keys(b.providerSettings)])) add(key, shown(a.providerSettings[key]), shown(b.providerSettings[key]));
  return out;
}

/**
 * Why a run's chunks cannot take the production profile now (null when they
 * can): a problem with it, another language, or another output format
 * (clips of one run share a format).
 */
export function productionRefusal(run: Pick<EffectiveVoiceConfig, 'language' | 'outputFormat'>, p: Pick<VoiceProductionView, 'problem' | 'effective' | 'profile'>): string | null {
  if (p.problem) return p.problem;
  if (!p.effective || !p.profile) return 'There is no production profile yet (it is made at the first plan)';
  const label = `${p.profile.name} v${p.profile.version}`;
  if (p.effective.language !== run.language) return `The production profile ${label} is for ${p.effective.language}; this run is ${run.language}`;
  if (p.effective.outputFormat !== run.outputFormat) return `The production profile ${label} makes ${p.effective.outputFormat} and this run is ${run.outputFormat}: clips of one run share a format — start a new run with the production profile`;
  return null;
}

/** "Say What?'s", or "the channel's" when the view does not name it. */
const channelOwner = (p: Partial<Pick<VoiceProductionView, 'channel'>>) => (p.channel ? `${p.channel.name}'s` : "the channel's");

/** How production's version is chosen: "follows the current version", "pinned to v1 (v2 available)", "Say What?'s voice (…)", "library default". */
export function productionMode(p: Pick<VoiceProductionView, 'mode' | 'profile' | 'newer'> & Partial<Pick<VoiceProductionView, 'channel'>>): string {
  if (p.mode === 'FOLLOW') return 'follows the current version';
  if (p.mode === 'PIN') return `pinned to v${p.profile?.version ?? '?'}${p.newer ? ` (v${p.newer.version} available)` : ''}`;
  if (p.mode === 'CHANNEL') return `${channelOwner(p)} voice (follows its current version)`;
  return 'library default';
}

/** The same in a word or two, for a choice's label: "follows", "pinned", "Say What?'s voice", "library default". */
export function productionModeWord(p: Pick<VoiceProductionView, 'mode'> & Partial<Pick<VoiceProductionView, 'channel'>>): string {
  if (p.mode === 'FOLLOW') return 'follows';
  if (p.mode === 'PIN') return 'pinned';
  if (p.mode === 'CHANNEL') return `${channelOwner(p)} voice`;
  return 'library default';
}

/**
 * The production choice that is no voice of the project's own, as the form offers it: in a channel, following the
 * channel's voice (saving it stores no profile of the project's); out of one, the library default.
 */
export function noOwnVoiceLabel(channel: VoiceProductionView['channel'], libraryDefault: { name: string; version: number } | null): string {
  const library = `the library default${libraryDefault ? ` (${libraryDefault.name} v${libraryDefault.version})` : ''}`;
  if (!channel) return `The library default${library.slice('the library default'.length)}`;
  if (channel.family) return `Follow ${channel.name}'s voice (${channel.family.name}, its current version)`;
  if (channel.requireExplicit) return `Follow ${channel.name}'s voice (none set yet: no run until the channel has one)`;
  return `Follow ${channel.name}'s voice (none set: ${library})`;
}

/** How a version was made: "saved from voice run 3 of tulip-mania (Acceptance experiment — C expressive)", "an edit of v1". */
export function originText(o: VoiceProfileView['origin']): string {
  switch (o.kind) {
    case 'EDIT':
      return `an edit of v${o.basedOnVersion}`;
    case 'DUPLICATE':
      return `a duplicate of ${o.fromFamily} v${o.fromVersion}`;
    case 'RUN':
      return `saved from ${o.takeId ? 'a take of ' : ''}voice run ${o.run} of ${o.project}${o.experiment ? ` (${o.experiment}${o.variant ? ` — ${o.variant}` : ''})` : ''}${o.reconstructed ? ', reconstructed from before saved profiles' : ''}`;
    default:
      return VOICE_PROFILE_ORIGIN_LABELS[o.kind];
  }
}

/**
 * A take's labels: the production profile it was made with, a temporary
 * override, and how it differs from its run. None for a take made with its
 * run's configuration. An A/B take's own strategy is its variant, not an
 * override worth a label.
 */
export function takeLabels(c: VoiceTakeConfigView, variant: string | null): { production: string | null; override: string | null; differs: string | null } {
  const override = c.override && variant ? { ...c.override, strategy: undefined } : c.override;
  const differs = variant ? c.differs.filter((d) => !d.startsWith('performance: ')) : c.differs;
  return {
    production: c.base === 'PRODUCTION' ? `production profile · ${profileLabel(c.profile)}` : null,
    override: isEmptyOverrides(override) ? null : `temporary override · ${describeOverrides(override)}`,
    differs: differs.length ? `differs from the run: ${differs.join('; ')}` : null,
  };
}

// ── Reviewing a run ──────────────────────────────────────────────────────────

/**
 * What "Approve all takes" did, in plain words: "Approved 11 takes", "All 11
 * takes were already approved", "Approved 9; 2 need a look first (blocking
 * findings on #4, #7)", then any already approved and the chunks with no
 * take to approve.
 */
export function approveAllText(r: ApproveAllTakesView): string {
  if (!r.approved && !r.skipped && !r.waiting.length) return !r.total ? 'This run has no takes yet' : r.total === 1 ? 'The take was already approved' : `All ${r.total} takes were already approved`;
  const parts = [
    r.skipped
      ? `${r.approved ? `Approved ${r.approved}` : 'None approved'}; ${r.skipped} need${r.skipped === 1 ? 's' : ''} a look first (blocking findings on ${r.blocked.join(', ')})`
      : r.approved
        ? `Approved ${r.approved} take${r.approved === 1 ? '' : 's'}`
        : 'No take was approved',
  ];
  if (r.alreadyApproved) parts.push(`${r.alreadyApproved} ${r.alreadyApproved === 1 ? 'was' : 'were'} already approved`);
  if (r.waiting.length) parts.push(`${r.waiting.length} ${r.waiting.length === 1 ? 'has' : 'have'} no take to approve yet (${r.waiting.join(', ')})`);
  return parts.join('; ');
}

/**
 * What the page says when a name was corrected after it was recorded (KI-973): "3 parts still say it the old way:
 * record them again, about US$0.05". `it`: the name the line stands beside; without one, any name. `offer` false:
 * nothing is to be recorded now (oldReadingsNext), so nothing is asked and no price is named. Null: no part does.
 */
export function oldReadingsText(
  parts: readonly OldReadingsView['parts'][number][],
  o: { mock: boolean; it?: boolean; offer?: boolean },
): string | null {
  if (!parts.length) return null;
  const one = parts.length === 1;
  const priced = parts.every((p) => p.estimatedUsd !== null);
  const usd = parts.reduce((n, p) => n + (p.estimatedUsd ?? 0), 0);
  const about = usd < 0.01 ? 'under US$0.01' : `about ${withLocal(`US$${usd.toFixed(2)}`, usd)}`;
  const cost = o.mock ? 'MOCK voice: no cost' : priced ? about : 'the cost is not known yet';
  const say = `${parts.length} ${one ? 'part still says' : 'parts still say'} ${o.it ? 'it' : 'a name'} the old way`;
  return o.offer === false ? say : `${say}: record ${one ? 'it' : 'them'} again, ${cost}`;
}

/** Why the page does not offer it once something is made with the narration, and what a new recording would mean. */
const KEPT_NOTES: Record<NarrationKeptBy, string> = {
  STORYBOARD:
    'The storyboard is already timed on this recording, so the story keeps it, and nothing needs doing. ' +
    'A new recording would mean timing the storyboard and making the video again.',
  PRESENTER_PARTS:
    "The presenter's parts are already made, so the episode keeps the recording they were made with, " +
    'and nothing needs doing. A new recording would mean making them again.',
};

/**
 * Whether the page offers to record those parts again now, and what it says with it (KI-973). Never on a narration
 * something is already made with: the take costs a cent or two, and what it undoes is the finished story (the
 * storyboard's times, the video) or the presenter's parts of the episode. The status does not say so: both stay at
 * VOICE_COMPLETE.
 */
export function oldReadingsNext(
  v: Pick<VoiceView, 'oldReadings' | 'editorial' | 'activeJob'> & { project: { status: string } },
  parts: number,
): { offer: boolean; note: string | null } {
  if (v.activeJob) {
    return { offer: false, note: 'A voice job is running: this line goes once every part says it the new way.' };
  }
  if (v.oldReadings?.kept) return { offer: false, note: KEPT_NOTES[v.oldReadings.kept] };
  if (!v.editorial.generate.allowed) {
    const why = 'This story is not at its narration step, so nothing can be recorded now';
    return { offer: false, note: `${why}: it keeps the recording it has.` };
  }
  if (v.project.status !== 'VOICE_COMPLETE') return { offer: true, note: null };
  const once = parts === 1 ? 'this part is' : 'these parts are';
  return { offer: true, note: `The narration is approved: once ${once} recorded, it needs approving again.` };
}

/**
 * Why the whole narration cannot be approved yet, approved takes or not (KI-973; null: it can, as far as names go): a
 * part still says a corrected name the old way, and the server refuses it. Sending the narration back stays open.
 */
export function oldNamesStop(v: Pick<VoiceView, 'oldReadings'>): string | null {
  const n = v.oldReadings && !v.oldReadings.kept ? v.oldReadings.parts.length : 0;
  if (!n) return null;
  const [parts, it] = n === 1 ? ['part still says', 'it'] : ['parts still say', 'them'];
  return `${n} ${parts} a name the old way: record ${it} again first, in the box at the top of the run.`;
}

/**
 * What the grey "Approve narration" waits for, in the order to do it, each with the part of the run it is done at
 * (KI-973, KI-975; none: it can be tapped). A name said the old way comes before the listening: the take that says it
 * cannot be approved, and the one recorded in its place is the one to hear.
 */
export function approveStops(
  v: Pick<VoiceView, 'oldReadings' | 'editorial'>,
): { text: string; at: 'names' | 'takes' }[] {
  const names = oldNamesStop(v);
  const waits = v.editorial.approve.waits;
  const takes = waits && `${names ? waits.replace(/^Listen first/, 'Then listen') : waits}.`;
  return [
    ...(names ? [{ text: names, at: 'names' as const }] : []),
    ...(takes ? [{ text: takes, at: 'takes' as const }] : []),
  ];
}

/** A name given as phonemes to a voice that takes none, beside that name or for the run (KI-973; null: none is). */
export function noPhonemesText(names: readonly string[]): string | null {
  if (!names.length) return null;
  const alias = PRONUNCIATION_METHOD_LABELS.ALIAS;
  return `This voice cannot use the phonemes given for ${names.join(', ')}: choose "${alias}" and write how it sounds.`;
}

/**
 * Findings about a run's narration as a whole, with what to do about each:
 * blocking, they stop it becoming the film's final narration (the VOICE
 * gate), never approving a take or storyboarding the run. Every other
 * finding is a take's (a take made with another voice is a warning: worth a
 * listen, it stops nothing).
 */
export const FINAL_NARRATION: Partial<Record<VoiceQaKind, string>> = {
  INCOMPLETE_NARRATION: 'Narrate the whole script',
  PRONUNCIATION_UNRESOLVED: 'Decide how names are said',
  STALE_SCRIPT: 'Narrate the current script',
  STALE_TEXT: 'The script changed under a chunk',
  ASSEMBLY_MISMATCH: 'Assemble the current takes',
  DUPLICATE_CHUNK: 'A part of the script is narrated twice',
  MISSING_CHUNK: 'A part of the script is not narrated',
};

/**
 * A run's findings in two kinds: its takes' — those still to review (a
 * count), what stops approving a take (blocking), what is worth a listen —
 * and the narration's as a whole (FINAL_NARRATION).
 */
export function splitFindings(qa: readonly VoiceQaFinding[]): { toReview: number; takes: VoiceQaFinding[]; checks: VoiceQaFinding[]; final: VoiceQaFinding[] } {
  const final = qa.filter((f) => f.kind in FINAL_NARRATION);
  const own = qa.filter((f) => !(f.kind in FINAL_NARRATION));
  return {
    toReview: own.filter((f) => f.kind === 'TAKE_UNREVIEWED').length,
    takes: own.filter((f) => f.severity === 'BLOCKING' && f.kind !== 'TAKE_UNREVIEWED'),
    checks: own.filter((f) => f.severity === 'WARNING'),
    final,
  };
}

/** What the final-narration findings do not stop, for the run shown. An episode's part is recorded whole (KI-975). */
export function finalNote(r: Pick<VoiceRunSummaryView, 'kind' | 'stale'>, kind: ProjectKind = 'FILM'): string {
  if (kind !== 'FILM') {
    if (r.stale) return `This run narrates an older version of the script: record ${RECORDED[kind]} again.`;
    if (r.kind !== 'FULL') return `This run is only a part: what counts is a recording of ${RECORDED[kind]}.`;
    return 'These stop the narration being approved; they do not stop approving its takes.';
  }
  if (r.stale) return 'This run narrates an older version of the script: it can no longer be storyboarded.';
  if (r.kind === 'FULL') return "These stop this run being approved as the film's final narration; they do not stop approving takes or storyboarding it.";
  return `None of this stops approving takes or storyboarding this ${r.kind === 'AUDITION' ? 'audition' : 'run'}: it matters only for the film's final narration, a run of the whole script.`;
}

/** "Run 3 · C expressive · 0/11 approved · ★ your chosen run", as the run picker lists it. */
export function runOption(r: Pick<VoiceRunSummaryView, 'number' | 'label' | 'variant' | 'stale' | 'chunkCount' | 'takes'>, chosen: boolean): string {
  return [`Run ${r.number}`, r.variant ?? r.label, `${r.takes.APPROVED ?? 0}/${r.chunkCount} approved`, r.stale ? 'older script' : null, chosen ? '★ your chosen run' : null].filter(Boolean).join(' · ');
}

// ── Recording all of it: an episode's parts, and a link that asks for it (KI-975) ──

/** What a project of each kind records, as its Voice page names it. */
const RECORDED: Readonly<Record<ProjectKind, string>> = {
  FILM: 'the whole film',
  EPISODE_STORY: 'the whole story',
  EPISODE_FRAME: 'the presenter’s lines',
};

/** Where the project page says that its final narration is approved: on the Voice page, by what is recorded there. */
export function voiceGateNote(kind: ProjectKind): string {
  if (kind === 'FILM') {
    return (
      "The film's final narration is approved on the Voice page, once the whole script is narrated and every take is " +
      'approved: an audition is never the final narration.'
    );
  }
  const whose = kind === 'EPISODE_FRAME' ? 'The presenter’s' : 'The story’s';
  return `${whose} narration is approved on the Voice page, once all of it is recorded and every take is approved.`;
}

/**
 * How the Voice page opens. A film starts with an audition, which finds its narrator, with every part of the page open.
 * A story and the presenter of an episode speak with the channel's voice and are recorded whole, so for them, and for
 * any link that asks for the whole of it, the scope is all of it and what is not needed for that is folded away.
 */
export function voiceOpens(
  kind: ProjectKind,
  linked: 'FULL' | undefined,
): { scope: VoiceScope['kind']; folded: boolean; tab: string; there: string; empty: string } {
  const film = kind === 'FILM';
  const tab = film ? 'Audition & generate' : 'Record';
  return {
    scope: linked ?? (film ? 'AUDITION' : 'FULL'),
    folded: !film || linked === 'FULL',
    tab,
    // Said beside a run that is not the whole of the script as it is now: where it is recorded.
    there: film ? `Narrate it on the ${tab} tab` : `Record ${RECORDED[kind]} on the ${tab} tab`,
    empty: film
      ? 'No voice run yet: start with an audition of the opening.'
      : `Nothing is recorded yet: record ${RECORDED[kind]} under Record.`,
  };
}

/**
 * Whether a link that asks for the whole recording opens with the record card: only while recording it is the next
 * thing to do. Not while a voice job runs or the autopilot has the project, and not where the whole of the approved
 * script is recorded and waits to be heard, or is approved: a link followed late must not offer to pay for it twice.
 * A failed project stands where it failed: something else that failed after the recording does not ask for a new one.
 */
export function recordsNow(
  p: Pick<ProjectDetailView, 'status' | 'failedFromStatus'> & Partial<Pick<ProjectDetailView, 'autopilot'>>,
  v: Pick<VoiceView, 'editorial'> & { runs: readonly Pick<VoiceRunSummaryView, 'kind' | 'stale'>[] },
): boolean {
  const at = p.status === 'FAILED' ? p.failedFromStatus : p.status;
  if (!v.editorial.generate.allowed || p.autopilot?.state === 'WORKING' || at === 'VOICE_COMPLETE') return false;
  return !(at === 'VOICE_REVIEW' && v.runs.some((r) => r.kind === 'FULL' && !r.stale));
}

/**
 * What is said above the button that records all of it, where all of it is recorded already (null: it is not). The
 * Record tab stays open then, with the whole story chosen, and nothing on it told that all of it would be bought again.
 */
export function recordsAllAgain(
  scope: VoiceScope['kind'],
  v: { project: Pick<VoiceView['project'], 'status'>; runs: readonly Pick<VoiceRunSummaryView, 'kind' | 'stale'>[] },
): string | null {
  const approved = v.project.status === 'VOICE_COMPLETE';
  if (scope !== 'FULL' || !(approved || v.project.status === 'VOICE_REVIEW')) return null;
  if (!v.runs.some((r) => r.kind === 'FULL' && !r.stale)) return null;
  return approved
    ? 'All of it is already recorded and approved: this records all of it again, at the whole price below, and the ' +
        'new recording needs your approval.'
    : 'All of it is already recorded: this records all of it again, at the whole price below, and you listen to the ' +
        'new recording from the start.';
}

type Decided = readonly Pick<
  VoiceView['pronunciations'][number],
  'term' | 'method' | 'pronunciation' | 'status' | 'withdrawn' | 'notNeeded'
>[];

/**
 * What the record card's price belongs to: the script, the voice, and the names once every one is decided. The price is
 * read once for it and again only when one of them changes: never at a key press, nor when the page is looked at again.
 * Names still to decide do not count: the first reading itself puts them on the list. Nor does an undecided name no
 * recording waits for (KI-993): it would hold the old price on the card after the last name that counts is decided.
 */
export function recordPlanKey(
  projectId: string,
  v: Pick<VoiceView, 'script'> & {
    production: Pick<VoiceProductionView, 'revision'> & { profile: { id: string } | null };
    pronunciations: Decided;
  },
): readonly unknown[] {
  const names = v.pronunciations.filter((x) => !x.withdrawn && (x.status === 'APPROVED' || !x.notNeeded));
  const decided = names.every((x) => x.status === 'APPROVED');
  const said = decided ? names.map((x) => `${x.term}=${x.method}:${x.pronunciation ?? ''}`).sort() : [];
  const voice = [v.production.profile?.id ?? null, v.production.revision];
  return ['voice-record-plan', projectId, v.script?.id ?? null, ...voice, ...said];
}

/** A length planned before anything is recorded: "about 75 s", "about 8 min". */
const aboutLength = (sec: number) => (sec < 100 ? `about ${Math.round(sec)} s` : `about ${Math.round(sec / 60)} min`);

/**
 * What a "yes" on the record card sends (KI-975): the whole script, in the voice and with the settings its price was
 * read for (`productionVersionId`, `selectionRevision`: the server refuses it where they have changed since), and
 * confirmed, as the owner has said yes to that price.
 */
export const recordRequest = (
  plan: Pick<VoicePlanView, 'profile'> & { configuration: Pick<VoicePlanView['configuration'], 'selectionRevision'> },
): CreateVoiceRunInput => ({
  scope: { kind: 'FULL' },
  productionVersionId: plan.profile.id,
  selectionRevision: plan.configuration.selectionRevision,
  options: {},
  confirm: true,
});

/** What the record card says of its plan. */
export interface RecordCardWords {
  /** The button's words, and the card's title: "Record the whole story". */
  label: string;
  /** "7,315 characters", "about 8 min", the price: null while the plan is not read, so no figure is made up. */
  facts: string[] | null;
  /** The question before it starts; null: it cannot start (not read yet, or `blocked`). */
  question: string | null;
  /** Why it cannot start from here, and the names that have to be decided first (none: something else stops it). */
  blocked: string | null;
  names: string[];
  /** What the voice account is likely to run short of (KI-913), which stops nothing. */
  warning: string | null;
}

/** The voice's model has no price (UNPRICED): the ordinary way asks for the same with its cost said to be unknown. */
const NO_PRICE =
  'This voice has no price yet, so it is not started from this card. ' +
  'You can still record it the ordinary way below: Plan, then Generate.';

/**
 * KI-975: the card a link to the whole recording opens with, from its plan (null: not read). Its one button names what
 * it costs, so a voice that costs money and has no price has none.
 */
export function recordCard(kind: ProjectKind, plan: VoicePlanView | null, said: Decided = []): RecordCardWords {
  const label = `Record ${RECORDED[kind]}`;
  if (!plan) return { label, facts: null, question: null, blocked: null, names: [], warning: null };
  const e = plansEstimate([plan]);
  const characters = `${e.characters.toLocaleString('en-US')} characters`;
  const facts = [characters, aboutLength(plan.estimate.plannedSec), costWords(e)];
  // The plan is from before the owner decided a name: what is still open is what counts.
  const done = new Set(said.filter((x) => x.status === 'APPROVED').map((x) => x.term));
  const names = plan.blocked ? plan.unresolvedPronunciations.filter((term) => !done.has(term)) : [];
  const shown = names.length > 6 ? `${names.slice(0, 5).join(', ')} and ${names.length - 5} more` : names.join(', ');
  const which = names.length === 1 ? 'how this name is said' : 'how these names are said';
  const decided = !!plan.blocked && plan.unresolvedPronunciations.length > 0 && !names.length;
  const other = decided ? 'The names are decided now: check again.' : plan.blocked;
  const unpriced = !e.mock && e.costUsd === null ? NO_PRICE : null;
  const blocked = names.length ? `First decide ${which}: ${shown}.` : (other ?? unpriced);
  const free = 'This is a practice voice: it costs nothing and speaks no words.';
  const question = `${label} now? ${e.mock ? free : `${characters} are sent to the voice, ${costWords(e)}.`}`;
  // The plan has no field of its own for the account's warning: it stands in front of the cost note.
  const warning = /^The voice account\b/.test(plan.estimate.costNote) ? plan.estimate.costNote : null;
  return { label, facts, question: blocked ? null : question, blocked, names, warning };
}

// ── How names are said (KI-993) ──────────────────────────────────────────────

/** One tap that decides several names, each as the page shows it. */
export interface NamesAtOnce {
  /** "Use all 3 suggestions": it says how many. */
  label: string;
  /** What is sent: exactly the names shown. */
  names: ApprovePronunciationsInput['names'];
  /** What each will be: "Alkmaar", "Say it as it is written". */
  says: { term: string; saying: string }[];
}

/** What stands on top of the names: the suggestions to ask for, and what one tap can decide. */
export interface NamesHelp {
  /** The button that asks for suggestions, with its price; null: every open name has one, or they are on their way. */
  ask: { label: string; note: string } | null;
  /** That they are on their way, that the last tap failed, or which names got none. */
  status: string | null;
  /** Every suggestion shown, when more than one name has one. */
  useAll: NamesAtOnce | null;
  /** The names with no suggestion. */
  asWritten: NamesAtOnce | null;
}

/** “A”, “B” and “C”; from five names on the first three and how many more. */
function namesInWords(terms: readonly string[]): string {
  const shown = (terms.length > 4 ? terms.slice(0, 3) : terms).map((t) => `“${t}”`);
  const more = terms.length - shown.length;
  if (more > 0) return `${shown.join(', ')} and ${more} more`;
  return shown.length > 1 ? `${shown.slice(0, -1).join(', ')} and ${shown.at(-1)}` : (shown[0] ?? '');
}

/**
 * KI-993: at Manual nothing had ever suggested how a name is said, so every name was typed or chosen by hand. The
 * price is the server's own (the constant its budget check uses), written on the button, and nothing is asked for
 * before the tap. The two taps for several names only ever touch names nobody has decided or begun to, and that a
 * recording waits for: a name the voice profile says already keeps the profile's way of saying it.
 */
export function namesHelp(v: Pick<VoiceView, 'pronunciations' | 'names'>): NamesHelp {
  const open = v.pronunciations.filter(isUndecidedName);
  const suggested = open.flatMap((x) => (x.proposal ? [{ id: x.id, term: x.term, ...x.proposal }] : []));
  const rest = open.filter((x) => !x.proposal);
  const written = { method: 'DEFAULT' as const, pronunciation: null };
  const other = rest.length === 1 ? 'Say the other one as written' : `Say the other ${rest.length} as written`;
  return {
    ask: askForNames(v.names, open.length),
    status: namesStatus(v.names),
    useAll:
      suggested.length > 1
        ? {
            label: `Use all ${suggested.length} suggestions`,
            names: suggested.map(({ id, method, pronunciation }) => ({ id, method, pronunciation })),
            says: suggested.map(({ term, saying }) => ({ term, saying })),
          }
        : null,
    // A single name has its own Save.
    asWritten:
      open.length > 1 && rest.length
        ? {
            label: suggested.length ? other : `Say all ${rest.length} of them as written`,
            names: rest.map((x) => ({ id: x.id, ...written })),
            says: rest.map((x) => ({ term: x.term, saying: pronunciationSaying(written) })),
          }
        : null,
  };
}

function askForNames(n: VoiceView['names'], open: number): NamesHelp['ask'] {
  if (!n?.asks || n.onItsWay) return null;
  const { asks, without } = n;
  const others = without === 1 ? 'the other one' : `the other ${without}`;
  const all = open === 1 ? 'it' : 'them';
  const which = asks < without ? `${asks} of them` : without < open ? others : all;
  const about = [`about $${n.estimateUsd.toFixed(2)}`, aboutLocal(n.estimateUsd)].filter(Boolean).join(', ');
  const price = n.mock ? 'practice: it costs nothing' : about;
  const sure = 'The names it is sure of are decided at once; each of the others gets a suggestion for you to decide.';
  const only = 'You get a suggestion beside each name. Nothing is decided until you tap.';
  return { label: `Suggest how to say ${which} (${price})`, note: n.approves ? sure : only };
}

function namesStatus(n: VoiceView['names']): string | null {
  if (!n) return null;
  if (n.onItsWay) return 'Suggestions are on their way. They show here by themselves, usually within a minute.';
  if (n.failed) return SUGGESTIONS_FAILED;
  if (!n.unanswered.length) return null;
  const it = n.unanswered.length === 1 ? 'it' : 'them';
  return `No suggestion came back for ${namesInWords(n.unanswered)}: decide ${it} yourself below.`;
}

/** A tap for suggestions that failed: the server's own sentence, or, where no answer came, what is so all the same. */
export function suggestError(e: Error): string {
  const answered = typeof (e as { status?: unknown }).status === 'number' && !/^HTTP \d+$/.test(e.message);
  if (answered) return e.message;
  return (
    'The answer did not reach this page. If the names were asked about, their suggestions show here by themselves: ' +
    'wait a few minutes before you ask again. You can also decide each name yourself below.'
  );
}

const namesAre = (n: number) => `${n} ${n === 1 ? 'name is' : 'names are'}`;

/** What a tap for suggestions did where the page does not show it: the names decided at once (level L1 and up). */
export const suggestedText = (r: SuggestedNamesView): string | null =>
  r.approved.length ? `${namesAre(r.approved.length)} decided: ${namesInWords(r.approved)}.` : null;

/** What a tap that decides several names did: how many, and those somebody decided another way meanwhile. */
export function approvedText(r: ApprovedNamesView): string {
  if (!r.changed.length) return `${namesAre(r.approved)} decided.`;
  const done = r.approved ? `${namesAre(r.approved)} decided.` : 'Your tap decided nothing:';
  const one = 'was decided meanwhile and is left as it is';
  const more = 'were decided meanwhile and are left as they are';
  return `${done} ${namesInWords(r.changed)} ${r.changed.length === 1 ? one : more}.`;
}

/** Beside a name that is open and no recording waits for: why, and what deciding it all the same would do. */
export function notNeededText(x: Pick<VoicePronunciationView, 'notNeeded'>): string | null {
  if (!x.notNeeded) return null;
  const { ruleSays } = x.notNeeded;
  if (!ruleSays) return 'No approved script says this name now, so no recording waits for it.';
  const rule = `The voice profile already says how: ${ruleSays}.`;
  return `${rule} There is nothing to decide; what you save here takes its place in this project.`;
}

/**
 * One name's plain way to decide it: the voice's own reading while the box is empty, else what is written in it. `says`
 * is what Save would have the voice say, `input` what it sends; null: nothing to save.
 * A name said by sound letters (IPA or Arpabet, under "More ways to say it") keeps them while the box is empty.
 */
export function plainSaying(
  x: Pick<VoicePronunciationView, 'method' | 'pronunciation' | 'status'>,
  text: string,
): { says: string; input: UpdatePronunciationInput | null } {
  const alias = text.trim();
  const letters = x.method === 'IPA' || x.method === 'CMU';
  const kept = letters ? { method: x.method, pronunciation: x.pronunciation } : null;
  const plain = alias ? { method: 'ALIAS' as const, pronunciation: alias } : null;
  const next = plain ?? kept ?? { method: 'DEFAULT' as const, pronunciation: null };
  const same = next.method === x.method && next.pronunciation === (x.pronunciation || null);
  const input = same && x.status === 'APPROVED' ? null : { ...next, status: 'APPROVED' as const };
  return { says: pronunciationSaying(next), input };
}

/** What the box starts with: the respelling the name has now. */
export const plainStart = (x: Pick<VoicePronunciationView, 'method' | 'pronunciation'>): string =>
  x.method === 'ALIAS' ? (x.pronunciation ?? '') : '';
