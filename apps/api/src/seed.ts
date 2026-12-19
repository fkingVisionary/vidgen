import { fileURLToPath } from 'node:url';
import { SAY_WHAT_VISUAL_PRESET, seedAnimationLibrary, seedSayWhat, type SayWhatSeedResult } from '@docengine/animation/seed';
import { pinProjectGuide } from '@docengine/channel';
import { createDatabase, type Database } from '@docengine/database';
import { ProjectService } from '@docengine/pipeline';
import { createProviders, type StorageProvider } from '@docengine/providers';
import { loadEnv, providerSelection, providerSettings, type Env } from './env.ts';
import { assertStudioBinding } from './studio-binding.ts';
import { seedDemoProject } from './demo.ts';
import { logEpisodeMediaSelfTest } from './media-selftest.ts';

/**
 * `pnpm db:seed` (dev) / `node apps/api/dist/seed.js` (Railway pre-deploy).
 * Check the workspace binding before any owner fixtures or storage. Customer
 * workspaces start empty and stay independent of the owner. After History &
 * Economics, the Say What? channel (Stage 3): its brand files need durable
 * storage, so with MOCK storage, storage that is not configured right, or
 * storage that cannot take the files when the channel is made, it is not
 * seeded this deploy (a WARNING line says why; nothing of it is written, and
 * the next deploy makes it). A channel already made is filled in with what
 * storage can take, the rest left for the next deploy. Only a defect of the
 * code or the image (a brand file missing when the channel is made) fails the
 * seed. Then the episode media self-test on this image's ffmpeg, logged only
 * (it never fails the deploy).
 */
async function main() {
  const env = loadEnv();
  const db = createDatabase({ connectionString: env.DATABASE_URL, maxConnections: 2 });
  try {
    await seedStudio(db, env);
  } finally {
    await db.$disconnect();
  }
  await logEpisodeMediaSelfTest();
}

export async function seedStudio(db: Database, env: Env) {
  await assertStudioBinding(db, env);
  if (env.STUDIO_KIND !== 'owner') {
    console.log('Customer workspace verified. Skipping owner projects, channels and assets.');
    return;
  }
  const result = await seedDemoProject(db, new ProjectService({ db }));
  console.log(
    result.created
      ? `Seeded demo project "Tulip Mania" (${result.projectId})`
      : `Demo project already exists (${result.projectId}); left unchanged`,
  );
  const storage = seedStorage(env);
  const library = await seedAnimationLibrary(db, storage.kind === 'durable' ? storage.storage : undefined);
  if (library.archived) console.log(`Channel "History & Economics" is archived (${library.channelId}): left as it is (no rule, no anchor, no new guide version)`);
  else console.log(library.created ? `Seeded channel "History & Economics" (${library.channelId})` : `Channel "History & Economics" already exists (${library.channelId}); left unchanged`);
  if (library.anchorsSet) console.log('Imported the approved style anchors of "History & Economics" and set them on its style guide');
  // Tulip Mania is a History & Economics video: put it in the channel once (a channel chosen since is left as it is),
  // pinned to the channel's newest guide version like every project put in a channel. A channel that is paused or
  // archived takes no project: the film is left where it is.
  const channel = await db.channel.findUniqueOrThrow({ where: { id: library.channelId }, select: { status: true } });
  const placed = channel.status === 'ACTIVE' ? await db.project.updateMany({ where: { id: result.projectId, channelId: null }, data: { channelId: library.channelId } }) : { count: 0 };
  if (channel.status !== 'ACTIVE' && (await db.project.count({ where: { id: result.projectId, channelId: null } }))) {
    console.log(`"Tulip Mania" is not put in the channel "History & Economics": the channel is ${channel.status.toLowerCase()}`);
  }
  if (placed.count) {
    const pinned = await pinProjectGuide(db, result.projectId);
    console.log(`Put "Tulip Mania" in the channel "History & Economics" (made with its guide v${pinned?.version ?? '-'})`);
  }
  if (storage.kind === 'mock') console.log('Storage is MOCK (in memory): the channel "Say What?" is not seeded (its brand files need durable storage)');
  else if (storage.kind === 'error') sayWhatSkipped(`its storage cannot be set up (${storage.message})`);
  else logSayWhat(await seedSayWhat(db, storage.storage, { voice: { model: storage.env.ELEVENLABS_MODEL_ID, outputFormat: storage.env.ELEVENLABS_OUTPUT_FORMAT }, root: BRAND_ROOT }));
}

/** The repository's root as the image lays it out (/app, from /app/apps/api/dist), where the brand files are read. */
const BRAND_ROOT = fileURLToPath(new URL('../../../', import.meta.url));

/** What the seed stores library files with: the configured object storage when it is durable; MOCK (in memory); or why it cannot be had. */
type SeedStorage = { kind: 'durable'; storage: StorageProvider; env: Env } | { kind: 'mock' } | { kind: 'error'; message: string };

/**
 * The configured object storage. History & Economics' style anchors are imported only into durable storage, and left
 * for a later seed otherwise (said so); Say What? is seeded only with it.
 */
function seedStorage(env: Env): SeedStorage {
  try {
    const storage = createProviders({ ...providerSelection(env), ai: 'mock', research: 'mock', voice: 'mock', image: 'mock', music: 'mock', video: 'mock', render: 'mock', publishing: 'mock' }, { settings: providerSettings(env) }).storage;
    if (storage.info.mock) {
      console.log('Storage is MOCK (in memory): the style anchors are not imported');
      return { kind: 'mock' };
    }
    return { kind: 'durable', storage, env };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.log(`Style anchors not imported: ${message}`);
    return { kind: 'error', message };
  }
}

/** Say What? left out of this deploy, loudly: nothing of it was written, and the next deploy seeds it. */
function sayWhatSkipped(reason: string): void {
  console.warn(`WARNING: the channel "Say What?" is not seeded this deploy: ${reason}`);
}

/** What the Say What? seed did, one line per change, then what it found and left as it is. */
function logSayWhat(r: SayWhatSeedResult): void {
  if (r.skipped && r.archived) return console.log('Channel "Say What?" is archived: left as it is (nothing registered, no new guide version)');
  if (r.skipped) return sayWhatSkipped(r.reason);
  if (r.created) {
    console.log(`Seeded channel "Say What?" (${r.channelId}) at guide v1: ${r.registered} brand files registered (${r.uploaded} uploaded), its own voice family bound, its presenter imported from the vector master, its look the cut-out cartoon (the ${SAY_WHAT_VISUAL_PRESET} visual profile, ${r.visualProfileFamilyId})`);
  } else {
    const added = [r.look ? `for its look (v${r.look.version})` : null, r.narrator ? `for its narrator (v${r.narrator.version})` : null, r.sfx ? `for its sound effects (v${r.sfx.version})` : null, r.scenes ? `for its scenes (v${r.scenes.version})` : null, r.sfxFlair ? `for its sound effects' flair (v${r.sfxFlair.version})` : null, r.opening ? `for its opening (v${r.opening.version})` : null, r.era ? `for its era mix (v${r.era.version})` : null].filter(Boolean);
    console.log(`Channel "Say What?" already exists (${r.channelId}, slug "${r.slug}"); ${added.length ? `${added.length === 1 ? 'a guide version is' : 'guide versions are'} added ${added.join(', ').replace(/, (?=[^,]*$)/, ' and ')}` : 'its guide versions are left unchanged'}`);
    if (r.registered) console.log(`Registered ${r.registered} missing Say What? brand file(s) (${r.uploaded} uploaded)`);
    if (r.voiceFamilyCreated) console.log(`Made the Say What? voice family and bound it to the channel (${r.voiceFamilyId})`);
    if (r.presenterImported) console.log('Imported the Say What? presenter from its vector master into the cast library');
  }
  if (r.look) {
    console.log(
      r.look.lookChanged
        ? `Gave "Say What?" the cut-out cartoon look as guide v${r.look.version} (the owner's decision SW-021): the cartoon style pack, flat even light, no shading, short words on the picture, the ${SAY_WHAT_VISUAL_PRESET} visual profile, and the look's approved style anchors (character ${r.look.anchors.character}, set ${r.look.anchors.set}). Its earlier versions are unchanged: a project pinned to one keeps the first look until it adopts the newest guide`
        : `Set the cartoon look's approved style anchors on "Say What?" as guide v${r.look.version} (character ${r.look.anchors.character}, set ${r.look.anchors.set})`,
    );
  }
  for (const note of r.notes) console.log(`  Say What?: ${note}`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
