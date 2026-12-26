import type { AnimationCheck, ChannelSfx } from '@docengine/core';
import type { EffectCue, EffectLevelReport } from '@docengine/render';
import { SPOT_OVER_SPEECH_DB, type OverSpeech, type SpotKind } from './flair.ts';
import type { EnsuredSounds } from './library.ts';
import { overClear, type PlannedSound, type SoundPlan } from './plan.ts';

/**
 * The render's sound effects in its report and checks (a channel with sound
 * effects only): 'sfx-levels' fails a mix that breaks the level rule or
 * plays an effect over a section's first words (counted in checksPassed,
 * like 'music-levels'); 'sfx' says what was placed and what could not be had
 * (information, like 'music': a story without its sounds still renders).
 */

/** A sound placed in the mix. */
export interface PlacedSound {
  id: string;
  role: PlannedSound['role'];
  description: string;
  key: string;
  startMs: number;
  endMs: number;
  assetId: string;
  reused: boolean;
  /** With flair only: the choreographer's action, or code's whoosh or impact. */
  kind?: SpotKind;
  /** A spot effect: the words or action it illustrates, and the word id it is on (SOUND-3). */
  cue?: string;
  word?: string | null;
  /** With SOUND-3's levels: over the narrator's words or in a pause, and its figure (dB below the voice). */
  underSpeech?: boolean;
  dbBelowVoice?: number;
}

/** With flair only (flair.ts): what kinds were placed, the density, and any spot effect over the narrator's words. */
export interface SfxFlairReport {
  kinds: Record<SpotKind, number>;
  /** Spot effects and beds per minute of the story. */
  perMinute: { spots: number; beds: number };
  /** Spot effects over a spoken word (none when every one sits in a pause), and how far under the voice they are there. */
  overSpeech: OverSpeech[];
  /** The figure a spot effect over a spoken word keeps (dB under the voice). */
  overSpeechDb: number;
}

/** The report's `sfx` section (the render report's contract keeps it as given). */
export interface SfxReport {
  rule: ChannelSfx;
  placed: PlacedSound[];
  beds: number;
  spots: number;
  generated: number;
  reused: number;
  /** Sounds that could not be had, and why. */
  missing: { key: string; why: string }[];
  /** Sounds the plan left out (the rules), and why. */
  dropped: SoundPlan['dropped'];
  /** Scenes that took their ambience from another scene in the same set. */
  inherited: number;
  /** Per section, where nothing plays. */
  clear: SoundPlan['clear'];
  levels: EffectLevelReport | null;
  /** The mix with the sounds failed and was made again without them. */
  mixedWithout: string | null;
  notes: string[];
  /** What the sounds cost this render (generation; the planning is in the choreographer's calls). */
  costUsd: number;
  /** With flair only. */
  flair?: SfxFlairReport;
}

/** The effects the mixer takes: each planned sound that was had, a spot effect cut to its file's length (a spot effect plays once). */
export function effectCues(plan: SoundPlan, ensured: Pick<EnsuredSounds, 'files'>, fileOf: (key: string) => string, minSpotMs = 300): { cues: EffectCue[]; placed: PlacedSound[] } {
  const cues: EffectCue[] = [];
  const placed: PlacedSound[] = [];
  for (const s of plan.sounds) {
    const f = ensured.files.get(s.key);
    if (!f) continue;
    const endMs = s.loop ? s.endMs : Math.min(s.endMs, s.startMs + f.durationMs);
    if (endMs - s.startMs < (s.loop ? 1 : minSpotMs)) continue;
    const fadeOutMs = Math.min(s.fadeOutMs, Math.max(0, endMs - s.startMs - s.fadeInMs));
    cues.push({ id: s.id, file: fileOf(s.key), startMs: s.startMs, endMs, role: s.role, loop: s.loop, fadeInMs: s.fadeInMs, fadeOutMs, ...(s.dbBelowVoice !== undefined ? { dbBelowVoice: s.dbBelowVoice } : {}) });
    placed.push({
      id: s.id,
      role: s.role,
      description: s.description,
      key: s.key,
      startMs: s.startMs,
      endMs,
      assetId: f.assetId,
      reused: f.reused,
      ...(s.kind ? { kind: s.kind } : {}),
      ...(s.cue !== undefined ? { cue: s.cue, word: s.word } : {}),
      ...(s.dbBelowVoice !== undefined ? { underSpeech: !!s.underSpeech, dbBelowVoice: s.dbBelowVoice } : {}),
    });
  }
  return { cues, placed };
}

const fmt = (n: number | null | undefined) => (n === null || n === undefined ? 'n/a' : `${n.toFixed(1)} dB`);
const minOf = (xs: (number | null)[]) => {
  const f = xs.filter((x): x is number => x !== null);
  return f.length ? Math.min(...f) : null;
};

/** A bed more than this under its aim wherever it plays is named (KI-983): held down so far it is hard to hear. */
const FAINT_BED_DB = 6;

/**
 * The ambience beds a viewer may not hear, each with how far under its aim it is where it comes nearest to it (KI-983;
 * KI-327 for the beds: 'sfx-levels' fails an effect only for being too loud).
 */
function faintBeds(effects: EffectLevelReport['effects'], rule: ChannelSfx): string[] {
  return effects.flatMap((e) => {
    if (e.role !== 'ambience') return [];
    const { underSpeechDbBelowVoice: words, betweenSpeechDbBelowVoice: pauses } = rule.ambience;
    const short = (ratio: number | null, aim: number) => (ratio === null ? null : ratio - aim);
    const under = minOf([short(e.speechRatioDb, words), short(e.gapRatioDb, pauses)]);
    return under !== null && under > FAINT_BED_DB ? [`${e.id ?? e.index} by ${fmt(under)}`] : [];
  });
}

/** The two checks of a render with sound effects. */
/** The spot effects' measures: one figure for all (SW-030), or under speech and in a pause apart (SOUND-3, each its own target). */
function spotMeasures(spot: EffectLevelReport['effects'], rule: ChannelSfx): string[] {
  if (!spot.length) return [];
  if (!spot.some((e) => e.targetDb !== undefined)) return [`spot effects ${fmt(minOf(spot.map((e) => e.peakRatioDb)))} under the voice (aim ${rule.spot.dbBelowVoice})`];
  const groups = new Map<number, number[]>();
  for (const e of spot) {
    const t = e.targetDb ?? rule.spot.dbBelowVoice;
    if (e.peakRatioDb !== null) groups.set(t, [...(groups.get(t) ?? []), e.peakRatioDb]);
  }
  return [...groups.entries()]
    .sort((a, b) => b[0] - a[0])
    .map(([t, xs]) => `spot effects ${t > rule.spot.dbBelowVoice ? 'under the words' : 'in a pause'} ${fmt(Math.min(...xs))} under the voice (aim ${t})`);
}

export function sfxChecks(r: Pick<SfxReport, 'rule' | 'placed' | 'beds' | 'spots' | 'generated' | 'reused' | 'missing' | 'clear' | 'levels' | 'mixedWithout' | 'flair'> & Partial<Pick<SfxReport, 'dropped'>>): AnimationCheck[] {
  const over = overClear(r.placed, r.clear);
  const l = r.levels;
  // With flair: a spot effect over a spoken word keeps SPOT_OVER_SPEECH_DB under the voice there (its fade counted).
  const words = r.flair?.overSpeech ?? [];
  const loudOverWords = words.filter((x) => x.ratioDb !== null && x.ratioDb < r.flair!.overSpeechDb - r.rule.toleranceDb);
  let levels: AnimationCheck;
  if (!l) levels = { name: 'sfx-levels', ok: over.length === 0, detail: r.mixedWithout ? `no sound effects in the mix (${r.mixedWithout})` : 'no sound effects in the mix' };
  else {
    const amb = l.effects.filter((e) => e.role === 'ambience');
    const spot = l.effects.filter((e) => e.role === 'spot');
    const bad = l.effects.filter((e) => !e.ok).map((e) => e.id ?? String(e.index));
    const measured = [
      amb.length ? `ambience ${fmt(minOf(amb.map((e) => e.speechRatioDb)))} under the voice under speech (aim ${r.rule.ambience.underSpeechDbBelowVoice}), ${fmt(minOf(amb.map((e) => e.gapRatioDb)))} between (aim ${r.rule.ambience.betweenSpeechDbBelowVoice})` : null,
      ...spotMeasures(spot, r.rule),
      l.bus.belowMusicDb !== null ? `all ${fmt(l.bus.belowMusicDb)} under the music` : null,
      r.flair ? (words.length ? `spot effects over the narrator's words ${fmt(minOf(words.map((x) => x.ratioDb)))} under the voice there (aim ${r.flair.overSpeechDb})` : 'no spot effect over a spoken word') : null,
    ].filter(Boolean);
    const problems = [
      ...(bad.length ? [`${bad.join(', ')} more than ${r.rule.toleranceDb} dB short of the rule`] : []),
      ...(!l.bus.ok ? ['all effects together break the rule (under the voice, or above the music)'] : []),
      ...(over.length ? [`${over.join(', ')} over a section's first words`] : []),
      ...(loudOverWords.length ? [`${loudOverWords.map((x) => x.id).join(', ')} over the narrator's words less than ${r.flair!.overSpeechDb} dB under the voice`] : []),
    ];
    levels = { name: 'sfx-levels', ok: l.ok && over.length === 0 && loudOverWords.length === 0, detail: problems.length ? `${problems.join('; ')} (see the sfx levels report)` : `${l.effects.length} effect(s) keep the rule: ${measured.join('; ')}${l.heard ? '; measured as heard (the beds after the duck under the voice, spot effects without it)' : ''}` };
  }
  const kinds = r.flair ? (Object.entries(r.flair.kinds) as [SpotKind, number][]).filter(([, n]) => n > 0).map(([k, n]) => `${n} ${k}`) : [];
  const density = r.flair ? `; ${r.flair.perMinute.spots} spot effect(s) and ${r.flair.perMinute.beds} bed(s) a minute${kinds.length ? ` (${kinds.join(', ')})` : ''}` : '';
  const pointless = (r.dropped ?? []).filter((d) => d.meaning).length;
  const meaning = pointless ? `; ${pointless} left out as not about its shot's words or action` : '';
  const placed = `${r.beds} ambience bed(s) and ${r.spots} spot effect(s) in the mix (${r.generated} generated, ${r.reused} reused)${density}${meaning}`;
  const missing = r.missing.length ? `; ${r.missing.length} could not be had (${[...new Set(r.missing.map((m) => m.why))].slice(0, 3).join('; ')}): the story renders without them` : '';
  const without = r.mixedWithout ? `; mixed without them: ${r.mixedWithout}` : '';
  const faint = l ? faintBeds(l.effects, r.rule) : [];
  const quieter = `may be hard to hear, more than ${FAINT_BED_DB} dB quieter than the aim`;
  const hard = faint.length ? `; ${faint.length} ambience bed(s) ${quieter}: ${faint.join(', ')}` : '';
  const aboveRests = -(l?.bus.restsBelowMusicDb ?? 0);
  const atRests = aboveRests > 0 ? `; ambience up to ${fmt(aboveRests)} over the music where the music rests` : '';
  const detail = `${placed}${missing}${without}${hard}${atRests}`;
  const info: AnimationCheck = { name: 'sfx', ok: r.missing.length === 0 && !r.mixedWithout, detail };
  return [levels, info];
}

/** The flair section of a report: the kinds placed, the density, and the spot effects over a spoken word. */
export function flairReport(placed: readonly Pick<PlacedSound, 'role' | 'kind'>[], durationMs: number, overSpeech: OverSpeech[]): SfxFlairReport {
  const kinds: Record<SpotKind, number> = { action: 0, whoosh: 0, impact: 0 };
  for (const p of placed) if (p.role === 'spot' && p.kind) kinds[p.kind]++;
  const minutes = Math.max(durationMs, 1) / 60_000;
  const n = (role: PlacedSound['role']) => +(placed.filter((p) => p.role === role).length / minutes).toFixed(2);
  return { kinds, perMinute: { spots: n('spot'), beds: n('ambience') }, overSpeech, overSpeechDb: SPOT_OVER_SPEECH_DB };
}

/**
 * The checks that never count in checksPassed (information): the list and what each one is are kept in
 * @docengine/core (information-checks.ts), where the dashboard reads it too (KI-911), and exported again here.
 */
export { INFORMATION_CHECKS } from '@docengine/core';
