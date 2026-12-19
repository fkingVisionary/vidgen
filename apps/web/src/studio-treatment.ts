import type { StudioDirection, StudioKit } from '@docengine/core';
import { blankDirection, cleanDirection } from './studio-memory-model.ts';

export const framing = { auto: 'Studio choice', wide: 'Wide shot', medium: 'Medium shot', detail: 'Close-up' };
export const motion = { auto: 'Studio choice', still: 'Locked camera', push: 'Slow push in', pan: 'Pan across' };
export const lettering = { auto: 'Studio choice', serif: 'Classic serif', bold: 'Bold sans', mono: 'Typewriter' };
export const music = { auto: 'Studio choice', quiet: 'No music', piano: 'Soft piano', strings: 'Cinematic strings', pulse: 'Electronic pulse', ambient: 'Ambient textures' };

export type Treatment = {
  title: string;
  frame: keyof typeof framing;
  move: keyof typeof motion;
  type: keyof typeof lettering;
  score: keyof typeof music;
};
export const emptyTreatment: Treatment = { title: '', frame: 'auto', move: 'auto', type: 'auto', score: 'auto' };

export function validTreatment(value: Treatment) {
  return !!value && typeof value.title === 'string' && value.title.length <= 64 && !/[\r\n\0]/.test(value.title) &&
    typeof value.frame === 'string' && Object.hasOwn(framing, value.frame) &&
    typeof value.move === 'string' && Object.hasOwn(motion, value.move) &&
    typeof value.type === 'string' && Object.hasOwn(lettering, value.type) &&
    typeof value.score === 'string' && Object.hasOwn(music, value.score);
}

interface Preset {
  label: string;
  look: StudioKit['look'];
  voice: StudioKit['voice'];
  structure: StudioDirection['structure'];
  pace: StudioDirection['pace'];
  settings: Omit<Treatment, 'title'>;
}
export const presets: Preset[] = [
  { label: 'Field notes', look: 'paper', voice: 'warm', structure: 'chronological', pace: 'measured',
    settings: { frame: 'wide', move: 'pan', type: 'serif', score: 'piano' } },
  { label: 'After dark', look: 'cinematic', voice: 'studio', structure: 'mystery', pace: 'measured',
    settings: { frame: 'detail', move: 'push', type: 'mono', score: 'strings' } },
  { label: 'Quick take', look: 'editorial', voice: 'bright', structure: 'explainer', pace: 'brisk',
    settings: { frame: 'medium', move: 'still', type: 'bold', score: 'pulse' } },
];

type DirectionDraft = { kit: StudioKit; direction?: StudioDirection; treatment?: Treatment };

/** Only the named controls change. Preserve the customer's own words and brand identity. */
export function withPreset(draft: DirectionDraft, preset: Preset) {
  return {
    kit: { ...draft.kit, look: preset.look, voice: preset.voice },
    direction: { ...(draft.direction ?? blankDirection), structure: preset.structure, pace: preset.pace },
    treatment: { title: draft.treatment?.title ?? '', ...preset.settings },
  };
}

export function matchesPreset({ kit, direction, treatment }: DirectionDraft, preset: Preset) {
  return kit.look === preset.look && kit.voice === preset.voice && direction?.pace === preset.pace &&
    direction.structure === preset.structure && treatment?.frame === preset.settings.frame &&
    treatment.move === preset.settings.move && treatment.type === preset.settings.type && treatment.score === preset.settings.score;
}

/** Compile once from the original notes. Re-edits and retries never append a previous set of choices. */
export function orderDirection({ direction, treatment }: Pick<DirectionDraft, 'direction' | 'treatment'>) {
  if (!treatment) return direction && cleanDirection(direction);
  const { title, frame, move, type, score } = treatment;
  const base = direction ?? blankDirection;
  const shots = [frame !== 'auto' && framing[frame], move !== 'auto' && motion[move]].filter(Boolean).join(' · ');
  const visuals = [
    base.visuals.trim(),
    title.trim() && 'Opening title “' + title.trim() + '”',
    type !== 'auto' && lettering[type] + ' lettering',
    shots && 'Opening shot — ' + shots,
  ].filter(Boolean).join('\n');
  const narration = [base.narration.trim(), score !== 'auto' && 'Soundtrack — ' + music[score]].filter(Boolean).join('\n');
  return cleanDirection({ ...base, visuals, narration });
}
