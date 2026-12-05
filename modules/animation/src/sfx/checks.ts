import type { AnimationCheck, ChannelSfx } from '@docengine/core';
import type { EffectCue, EffectLevelReport } from '@docengine/render';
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
    cues.push({ id: s.id, file: fileOf(s.key), startMs: s.startMs, endMs, role: s.role, loop: s.loop, fadeInMs: s.fadeInMs, fadeOutMs });
    placed.push({ id: s.id, role: s.role, description: s.description, key: s.key, startMs: s.startMs, endMs, assetId: f.assetId, reused: f.reused });
  }
  return { cues, placed };
}

const fmt = (n: number | null | undefined) => (n === null || n === undefined ? 'n/a' : `${n.toFixed(1)} dB`);
const minOf = (xs: (number | null)[]) => {
  const f = xs.filter((x): x is number => x !== null);
  return f.length ? Math.min(...f) : null;
};

/** The two checks of a render with sound effects. */
export function sfxChecks(r: Pick<SfxReport, 'rule' | 'placed' | 'beds' | 'spots' | 'generated' | 'reused' | 'missing' | 'clear' | 'levels' | 'mixedWithout'>): AnimationCheck[] {
  const over = overClear(r.placed, r.clear);
  const l = r.levels;
  let levels: AnimationCheck;
  if (!l) levels = { name: 'sfx-levels', ok: over.length === 0, detail: r.mixedWithout ? `no sound effects in the mix (${r.mixedWithout})` : 'no sound effects in the mix' };
  else {
    const amb = l.effects.filter((e) => e.role === 'ambience');
    const spot = l.effects.filter((e) => e.role === 'spot');
    const bad = l.effects.filter((e) => !e.ok).map((e) => e.id ?? String(e.index));
    const measured = [
      amb.length ? `ambience ${fmt(minOf(amb.map((e) => e.speechRatioDb)))} under the voice under speech (aim ${r.rule.ambience.underSpeechDbBelowVoice}), ${fmt(minOf(amb.map((e) => e.gapRatioDb)))} between (aim ${r.rule.ambience.betweenSpeechDbBelowVoice})` : null,
      spot.length ? `spot effects ${fmt(minOf(spot.map((e) => e.peakRatioDb)))} under the voice (aim ${r.rule.spot.dbBelowVoice})` : null,
      l.bus.belowMusicDb !== null ? `all ${fmt(l.bus.belowMusicDb)} under the music` : null,
    ].filter(Boolean);
    const problems = [
      ...(bad.length ? [`${bad.join(', ')} more than ${r.rule.toleranceDb} dB short of the rule`] : []),
      ...(!l.bus.ok ? ['all effects together break the rule (under the voice, or above the music)'] : []),
      ...(over.length ? [`${over.join(', ')} over a section's first words`] : []),
    ];
    levels = { name: 'sfx-levels', ok: l.ok && over.length === 0, detail: problems.length ? `${problems.join('; ')} (see the sfx levels report)` : `${l.effects.length} effect(s) keep the rule: ${measured.join('; ')}` };
  }
  const placed = `${r.beds} ambience bed(s) and ${r.spots} spot effect(s) in the mix (${r.generated} generated, ${r.reused} reused)`;
  const missing = r.missing.length ? `; ${r.missing.length} could not be had (${[...new Set(r.missing.map((m) => m.why))].slice(0, 3).join('; ')}): the story renders without them` : '';
  const without = r.mixedWithout ? `; mixed without them: ${r.mixedWithout}` : '';
  const info: AnimationCheck = { name: 'sfx', ok: r.missing.length === 0 && !r.mixedWithout, detail: `${placed}${missing}${without}` };
  return [levels, info];
}

/** Checks that never count in checksPassed: information (no music, sounds that could not be had). */
export const INFORMATION_CHECKS: readonly string[] = ['music', 'sfx'];
