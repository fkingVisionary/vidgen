import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { HISTORY_ECONOMICS_CHANNEL, HISTORY_ECONOMICS_QUALITY_RULES, historyEconomicsGuide } from '@docengine/core';
import type { Database } from '@docengine/database';
import type { StorageProvider } from '@docengine/providers';
import { importStyleAnchor } from '../cast/anchors.ts';
import { createChannel, ensureGuideRules, findChannel, getEffectiveGuide, setStyleAnchors } from './service.ts';

/**
 * Seeds the animation library (idempotent; `pnpm db:seed` and every deploy
 * run it): the "History & Economics" channel with its first style guide —
 * the cut-out cartoon style pack, the history tone profile (serious, curious,
 * dramatic, tense, melancholy, wonder; never playful or novelty) and the two
 * rules from the look tests (R5). A channel that already exists keeps its
 * guide (it may have moved on).
 *
 * Revision 2: with storage, the approved prototype's style anchors (the
 * Dutch merchant as the character anchor, the tavern as the set anchor;
 * files in modules/animation/assets/history-economics) are imported into the
 * channel's library once (by checksum) and set as the guide's anchors when
 * it has none; the quality rules are added when missing. Each is a new guide
 * version only when something changes.
 */
const ANCHOR_DIR = 'modules/animation/assets/history-economics';
/**
 * Where an anchor file is: beside this source file (development, tests), else under the working directory (the
 * bundled API runs from /app in the image, which copies modules/animation/assets).
 */
function anchorFile(name: string): string {
  const candidates = [fileURLToPath(new URL(`../../assets/history-economics/${name}`, import.meta.url)), join(process.cwd(), ANCHOR_DIR, name), join(process.cwd(), '../..', ANCHOR_DIR, name)];
  return candidates.find((c) => existsSync(c)) ?? candidates[0]!;
}

export const HISTORY_ECONOMICS_ANCHOR_FILES = {
  character: anchorFile('character-anchor.png'),
  set: anchorFile('set-anchor.png'),
} as const;

/**
 * `archived` (only when true): the channel exists and a person archived it, so the seed left it completely alone: no
 * rule, no anchor, no new guide version. A fresh database still gets the channel ACTIVE.
 */
export async function seedAnimationLibrary(db: Database, storage?: StorageProvider): Promise<{ channelId: string; created: boolean; anchorsSet: boolean; archived?: true }> {
  let channelId: string;
  let created = false;
  const existing = await db.channel.findUnique({ where: { slug: HISTORY_ECONOMICS_CHANNEL.slug }, select: { id: true, status: true } });
  if (existing?.status === 'ARCHIVED') return { channelId: existing.id, created: false, anchorsSet: false, archived: true };
  if (existing) channelId = existing.id;
  else {
    try {
      channelId = (await createChannel(db, { ...HISTORY_ECONOMICS_CHANNEL, guide: historyEconomicsGuide(new Date().toISOString()) }, 'seed')).channelId;
      created = true;
    } catch (err) {
      // Seeded at the same time by another process: theirs stands.
      const channel = await findChannel(db, HISTORY_ECONOMICS_CHANNEL.slug).catch(() => null);
      if (!channel) throw err;
      channelId = channel.id;
    }
  }
  if (!storage) return { channelId, created, anchorsSet: false };
  await ensureGuideRules(db, channelId, HISTORY_ECONOMICS_QUALITY_RULES, 'seed');
  const guide = await getEffectiveGuide(db, channelId);
  const anchors = guide.content.visualStyle.anchors;
  if (anchors.character && anchors.set) return { channelId, created, anchorsSet: false };
  const character = anchors.character ?? (await importStyleAnchor(db, storage, channelId, await readFile(HISTORY_ECONOMICS_ANCHOR_FILES.character), 'character')).id;
  const set = anchors.set ?? (await importStyleAnchor(db, storage, channelId, await readFile(HISTORY_ECONOMICS_ANCHOR_FILES.set), 'set')).id;
  await setStyleAnchors(db, channelId, { character, set }, 'seed');
  return { channelId, created, anchorsSet: true };
}

// Say What? (Stage 3): seeded after History & Economics by the same deploy step.
export { SAY_WHAT_SEED_ACTOR, SAY_WHAT_VISUAL_PRESET, brandRoot, seedSayWhat, type SayWhatSeedResult, type SeedSayWhatOptions } from './say-what-seed.ts';
