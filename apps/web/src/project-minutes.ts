import { DEFAULT_TARGET_MINUTES } from '@docengine/core';

/**
 * The minutes the editor set on a new project, as its own target. None set: the project follows its channel
 * format's minutes (the defaults out of a channel). One set: the other is the default, widened to keep min ≤ max.
 */
export function ownMinutes(min: string, max: string): { targetMinutesMin?: number; targetMinutesMax?: number } {
  const a = min.trim() ? Number(min) : null;
  const b = max.trim() ? Number(max) : null;
  if (a === null && b === null) return {};
  return { targetMinutesMin: a ?? Math.min(DEFAULT_TARGET_MINUTES.min, b!), targetMinutesMax: b ?? Math.max(DEFAULT_TARGET_MINUTES.max, a!) };
}
