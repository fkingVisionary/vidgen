import { ChannelStyleGuideContent, GuideRuleId, type GuideRule, type GuideRuleArea, type GuideRuleSource, type MusicTone, type MusicToneProfile } from '@docengine/core';
import type { ChannelStyleGuide } from '@docengine/database';

/**
 * The pure side of a channel's style guide: reading a stored version
 * strictly, adding a rule (the content of the next version), and the tone
 * test every music choice goes through.
 */

/** A guide version's content as stored, read strictly: a version that does not parse is an error naming it, never a default. */
export function guideContent(row: Pick<ChannelStyleGuide, 'visualStyle' | 'captionStyle' | 'musicTone' | 'pacing' | 'rules' | 'version'> & { scriptStyle?: string | null }): ChannelStyleGuideContent {
  const parsed = ChannelStyleGuideContent.safeParse({ visualStyle: row.visualStyle, captionStyle: row.captionStyle, musicTone: row.musicTone, pacing: row.pacing, rules: row.rules, ...(row.scriptStyle ? { scriptStyle: row.scriptStyle } : {}) });
  if (!parsed.success) throw new Error(`Style guide v${row.version}: it cannot be read (${parsed.error.issues.slice(0, 3).map((i) => `${i.path.join('.') || 'value'}: ${i.message}`).join('; ')})`);
  return parsed.data;
}

/** A rule id from its text, unique among the ids given ("music-never-playful", then "-2", "-3"…). */
export function ruleIdFor(area: GuideRuleArea, text: string, taken: readonly string[]): string {
  const words = text
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .split(' ')
    .filter(Boolean)
    .slice(0, 6);
  const base = GuideRuleId.parse(`${area}-${words.join('-') || 'rule'}`.slice(0, 56).replace(/-+$/, ''));
  for (let n = 1; ; n++) {
    const id = n === 1 ? base : `${base}-${n}`;
    if (!taken.includes(id)) return id;
  }
}

/** The next version's content: the same guide with one more rule (a repeated id is refused). */
export function withRule(content: ChannelStyleGuideContent, rule: { id?: string; area: GuideRuleArea; text: string; source: GuideRuleSource }, at: Date): { content: ChannelStyleGuideContent; rule: GuideRule } {
  const taken = content.rules.map((r) => r.id);
  const id = rule.id ?? ruleIdFor(rule.area, rule.text, taken);
  if (taken.includes(id)) throw new GuideRuleConflictError(`The guide already has a rule "${id}"`);
  const made: GuideRule = { id, area: rule.area, text: rule.text.trim(), source: rule.source, createdAt: at.toISOString() };
  return { content: ChannelStyleGuideContent.parse({ ...content, rules: [...content.rules, made] }), rule: made };
}

export class GuideRuleConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'GuideRuleConflictError';
  }
}

/** Whether a track with these tones may be used under this profile: at least one allowed tone, no banned tone. */
export function tonesAllowed(profile: Pick<MusicToneProfile, 'allowedTones' | 'bannedTones'>, tones: readonly MusicTone[]): boolean {
  return tones.some((t) => profile.allowedTones.includes(t)) && !tones.some((t) => profile.bannedTones.includes(t));
}

/** Whether a track may be used under a tone profile (and, when given, carries the wanted tone, which must itself be allowed). */
export function trackEligible(track: { enabled: boolean; claimStatus: string; tones: readonly MusicTone[] }, profile: Pick<MusicToneProfile, 'allowedTones' | 'bannedTones'>, tone?: MusicTone): boolean {
  if (!track.enabled || track.claimStatus === 'CLAIMED') return false;
  if (!tonesAllowed(profile, track.tones)) return false;
  if (tone === undefined) return true;
  return profile.allowedTones.includes(tone) && track.tones.includes(tone);
}
