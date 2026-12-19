import type { StudioDirection } from '@docengine/core';

export const structures = { auto: 'Studio choice', chronological: 'Chronological', mystery: 'Mystery and reveal', explainer: 'Step by step' };
export const pacing = { auto: 'Studio choice', brisk: 'Brisk', measured: 'Measured' };
export const blankDirection: StudioDirection = {
  pace: 'auto', structure: 'auto', characters: '', visuals: '', narration: '', avoid: [],
};

/** Keep first spelling, original order and single-line entries. Never silently trim the list to fit. */
export function uniqueNotes(notes: string[]) {
  const seen = new Set<string>();
  return notes.map(note => note.trim()).filter(note => {
    const key = note.toLowerCase().replace(/\s+/gu, ' ');
    if (!key || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export function notesIssue(entries: string[], limit: number) {
  const notes = uniqueNotes(entries);
  if (notes.length > limit) return 'Keep up to ' + limit + ' things to avoid.';
  if (notes.some(note => note.length > 120 || /[\n\r\0]/.test(note))) return 'Keep each thing to avoid on one line with up to 120 characters.';
  return '';
}

// A draft can contain blanks and overlong individual lines while the person is editing.
// Total length is bounded by the textarea. Validate each entry again before submission.
export function restorableDirection(value: StudioDirection) {
  const text = (item: unknown, limit: number) => typeof item === 'string' && item.length <= limit && !item.includes('\0');
  return !!value && typeof value.structure === 'string' && Object.hasOwn(structures, value.structure)
    && typeof value.pace === 'string' && Object.hasOwn(pacing, value.pace)
    && text(value.characters, 500) && text(value.visuals, 500) && text(value.narration, 300)
    && Array.isArray(value.avoid) && value.avoid.every(item => text(item, 12 * 121))
    && value.avoid.join('\n').length <= 12 * 121;
}

export function directionIssue(value: StudioDirection) {
  return restorableDirection(value) ? notesIssue(value.avoid, 12) : 'Check the length and format of your creative direction.';
}

/** Snapshot only the fields a buyer chose. No ratings, version numbers or profile references. */
export function cleanDirection(source: StudioDirection): StudioDirection | undefined {
  const result: StudioDirection = {
    structure: source.structure, pace: source.pace,
    characters: source.characters.trim(), visuals: source.visuals.trim(), narration: source.narration.trim(),
    avoid: uniqueNotes(source.avoid),
  };
  return result.structure !== 'auto' || result.pace !== 'auto' || result.characters || result.visuals ||
    result.narration || result.avoid.length ? result : undefined;
}

export function applyDirection(base: StudioDirection | undefined, patch: Partial<StudioDirection>): StudioDirection {
  const current = base ?? blankDirection;
  return { ...current, ...patch, avoid: patch.avoid ? uniqueNotes([...current.avoid, ...patch.avoid]) : [...current.avoid] };
}

export function directionDetails(value: StudioDirection) {
  return [
    ['Structure', value.structure === 'auto' ? '' : structures[value.structure]],
    ['Pacing', value.pace === 'auto' ? '' : pacing[value.pace]],
    ['Characters', value.characters.trim()],
    ['Visuals', value.visuals.trim()],
    ['Narration', value.narration.trim()],
    ['Avoid', uniqueNotes(value.avoid).join(' · ')],
  ].filter(([, text]) => text);
}
