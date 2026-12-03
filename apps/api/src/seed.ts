import { existsSync } from 'node:fs';
import { seedAnimationLibrary } from '@docengine/animation/seed';
import { pinProjectGuide } from '@docengine/channel';
import { createDatabase } from '@docengine/database';
import { ProjectService } from '@docengine/pipeline';
import { createProviders, type StorageProvider } from '@docengine/providers';
import { parseEnv, providerSelection, providerSettings } from './env.ts';
import { seedDemoProject } from './demo.ts';
import { logEpisodeMediaSelfTest } from './media-selftest.ts';

/**
 * `pnpm db:seed` (dev) / `node apps/api/dist/seed.js` (Railway pre-deploy).
 * Only needs DATABASE_URL. Safe to run on every deploy. Then the episode
 * media self-test on this image's ffmpeg, logged only (it never fails the
 * deploy).
 */
async function main() {
  for (const f of ['.env', '../../.env']) {
    if (existsSync(f)) {
      process.loadEnvFile(f);
      break;
    }
  }
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('DATABASE_URL is not set');
  const db = createDatabase({ connectionString: url, maxConnections: 2 });
  try {
    const result = await seedDemoProject(db, new ProjectService({ db }));
    console.log(
      result.created
        ? `Seeded demo project "Tulip Mania" (${result.projectId})`
        : `Demo project already exists (${result.projectId}); left unchanged`,
    );
    const library = await seedAnimationLibrary(db, durableStorage());
    console.log(library.created ? `Seeded channel "History & Economics" (${library.channelId})` : `Channel "History & Economics" already exists (${library.channelId}); left unchanged`);
    if (library.anchorsSet) console.log('Imported the approved style anchors of "History & Economics" and set them on its style guide');
    // Tulip Mania is a History & Economics video: put it in the channel once (a channel chosen since is left as it is),
    // pinned to the channel's newest guide version like every project put in a channel.
    const placed = await db.project.updateMany({ where: { id: result.projectId, channelId: null }, data: { channelId: library.channelId } });
    if (placed.count) {
      const pinned = await pinProjectGuide(db, result.projectId);
      console.log(`Put "Tulip Mania" in the channel "History & Economics" (made with its guide v${pinned?.version ?? '-'})`);
    }
  } finally {
    await db.$disconnect();
  }
  await logEpisodeMediaSelfTest();
}

/**
 * The configured object storage, when it is durable (the style anchors are imported into it); undefined with MOCK
 * (in-memory) storage or when the environment cannot be read: the anchors are then left for a later seed.
 */
function durableStorage(): StorageProvider | undefined {
  try {
    const env = parseEnv(process.env);
    const storage = createProviders({ ...providerSelection(env), ai: 'mock', research: 'mock', voice: 'mock', image: 'mock', music: 'mock', video: 'mock', render: 'mock', publishing: 'mock' }, { settings: providerSettings(env) }).storage;
    if (storage.info.mock) {
      console.log('Storage is MOCK (in memory): the style anchors are not imported');
      return undefined;
    }
    return storage;
  } catch (err) {
    console.log(`Style anchors not imported: ${err instanceof Error ? err.message : String(err)}`);
    return undefined;
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
