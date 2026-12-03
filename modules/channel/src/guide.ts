import { ChannelStyleGuideContent } from '@docengine/core';
import type { ChannelStyleGuide } from '@docengine/database';
import { ChannelConfigError } from './errors.ts';

/** The stored columns that make up a guide version's content (a version stored before profiles has profile {}). */
export type GuideRow = Pick<ChannelStyleGuide, 'visualStyle' | 'captionStyle' | 'musicTone' | 'pacing' | 'rules' | 'version'> & { scriptStyle?: string | null; profile?: unknown };

/**
 * A guide version's content as stored, read strictly: a version that does not
 * parse is an error naming it, never a default. An absent column (a caller
 * that did not select it) reads as its default; a present but unknown or empty
 * script style is an error.
 */
export function guideContent(row: GuideRow): ChannelStyleGuideContent {
  const parsed = ChannelStyleGuideContent.safeParse({
    visualStyle: row.visualStyle,
    captionStyle: row.captionStyle,
    musicTone: row.musicTone,
    pacing: row.pacing,
    rules: row.rules,
    scriptStyle: row.scriptStyle ?? undefined,
    profile: row.profile ?? undefined,
  });
  if (!parsed.success) throw new ChannelConfigError(`Style guide v${row.version}: it cannot be read (${parsed.error.issues.slice(0, 3).map((i) => `${i.path.join('.') || 'value'}: ${i.message}`).join('; ')})`);
  return parsed.data;
}
