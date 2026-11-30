import { HISTORY_ECONOMICS_CHANNEL, historyEconomicsGuide } from '@docengine/core';
import type { Database } from '@docengine/database';
import { createChannel, findChannel } from './service.ts';

/**
 * Seeds the animation library (idempotent; `pnpm db:seed` and every deploy
 * run it): the "History & Economics" channel with its first style guide —
 * the cut-out cartoon style pack, the history tone profile (serious, curious,
 * dramatic, tense, melancholy, wonder; never playful or novelty) and the two
 * rules from the look tests (R5). A channel that already exists is left
 * exactly as it is (its guide may have moved on).
 */
export async function seedAnimationLibrary(db: Database): Promise<{ channelId: string; created: boolean }> {
  const existing = await db.channel.findUnique({ where: { slug: HISTORY_ECONOMICS_CHANNEL.slug }, select: { id: true } });
  if (existing) return { channelId: existing.id, created: false };
  try {
    const guide = await createChannel(db, { ...HISTORY_ECONOMICS_CHANNEL, guide: historyEconomicsGuide(new Date().toISOString()) }, 'seed');
    return { channelId: guide.channelId, created: true };
  } catch (err) {
    // Seeded at the same time by another process: theirs stands.
    const channel = await findChannel(db, HISTORY_ECONOMICS_CHANNEL.slug).catch(() => null);
    if (channel) return { channelId: channel.id, created: false };
    throw err;
  }
}
