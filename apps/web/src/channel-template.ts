import { HISTORY_ECONOMICS_PROFILE, PROFILE_FIELDS_WITHOUT_DEFAULT, historyEconomicsGuide } from '@docengine/core';

/**
 * The guide a new channel starts from (JSON, to rewrite): the history
 * channel's look and rules, and its profile with every field that has no
 * default left blank (""). The server refuses a blank as not stated, naming
 * each, so the template is never a channel by itself: every creative field
 * is written for the new channel first.
 */
export function newChannelGuideTemplate(createdAt: string = new Date().toISOString()): string {
  const profile = structuredClone(HISTORY_ECONOMICS_PROFILE) as unknown as Record<string, unknown>;
  for (const path of PROFILE_FIELDS_WITHOUT_DEFAULT) {
    let at = profile;
    for (const key of path.slice(0, -1)) at = at[key] as Record<string, unknown>;
    at[path[path.length - 1]!] = '';
  }
  return JSON.stringify({ ...historyEconomicsGuide(createdAt), profile }, null, 2);
}
