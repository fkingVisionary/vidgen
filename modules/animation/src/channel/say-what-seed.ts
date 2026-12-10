import { createHash, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  BRAND_REGISTRY,
  SAY_WHAT_BRAND_FILES,
  SAY_WHAT_BRAND_SET,
  SAY_WHAT_CHANNEL,
  SAY_WHAT_FIRST_LOOK,
  SAY_WHAT_LOOK,
  SAY_WHAT_LOOK_DECISION,
  SAY_WHAT_NARRATOR,
  SAY_WHAT_NARRATOR_DECISION,
  SAY_WHAT_OPENING_DECISION,
  SAY_WHAT_PACING,
  SAY_WHAT_PRESENTER,
  SAY_WHAT_PRESENTER_LOOK,
  SAY_WHAT_NARRATOR_LIVING,
  SAY_WHAT_SCENES_DECISION,
  SAY_WHAT_SFX_DECISION,
  SAY_WHAT_STAGING,
  SAY_WHAT_STYLE_PACK,
  SAY_WHAT_VISUAL_PRESET,
  SAY_WHAT_VOICE,
  BrandRegistryError,
  brandRole,
  channelBrandAssets,
  presenterMascotAssets,
  sayWhatGuide,
  sayWhatProfile,
  withSayWhatOpening,
  type BrandAssetMetadata,
  type BrandFile,
  type RegisteredBrandAsset,
} from '@docengine/channel';
import { DEFAULT_VOICE_PROFILE_CONFIG, type ChannelNarrator, type ChannelSfx, type ChannelStaging, type ChannelStyleGuideContent, type EffectiveVoiceConfig, type EraPolicy, type HonestyLabels } from '@docengine/core';
import type { ChannelFormat } from '@docengine/core';
import type { Database, Prisma, Tx } from '@docengine/database';
import { ConflictError, NotFoundError } from '@docengine/pipeline';
import { ELEVENLABS_SETTINGS, normalizeVoiceSettings, type ProviderInfo, type StorageProvider } from '@docengine/providers';
import { ensureVisualPreset } from '@docengine/storyboard';
import { createProfileFamilyIn } from '@docengine/voice';
import { importStyleAnchor } from '../cast/anchors.ts';
import { PAINTED_ROW_FREES_KEY, VECTOR_MASTER_IMPORT, importPresenterMaster, isImportedVectorMaster, type PresenterImport } from '../cast/import.ts';
import { CARTOON_ANCHOR_FILES } from './anchor-files.ts';
import { checkProfileReferences, createChannel, getEffectiveGuide, profileReferenceProblems, reviseGuide } from './service.ts';
// The narrator modes' step (SW-042): its own import, so it merges beside the other steps' without touching theirs.
import { SAY_WHAT_NARRATOR_MODES_DECISION, sayWhatNarratorModes } from '@docengine/channel';
import type { ChannelNarratorModes } from '@docengine/core';
// The thumbnails' step (THUMB-1, SW-035): its own import, so it merges beside the other steps' without touching theirs.
import { SAY_WHAT_COSTUME_FILES, SAY_WHAT_COSTUMES_APPROVAL, SAY_WHAT_ERA_DECISION, SAY_WHAT_HONESTY_LABELS, SAY_WHAT_LABELS_DECISION, SAY_WHAT_PERIOD_COSTUME, SAY_WHAT_THUMBNAILS_DECISION, SAY_WHAT_THUMBNAIL_LAYOUTS, SAY_WHAT_THUMBNAIL_LAYOUTS_V1, sayWhatEra } from '@docengine/channel';
// The caption look's step (CAPS-1, SW-041): its own imports, beside the other steps'.
import { SAY_WHAT_CAPTIONS_DECISION, sayWhatCaptionLook } from '@docengine/channel';
import { ChannelProfile, type CaptionLook } from '@docengine/core';
// The music's step (MUSIC-2, SW-045): its own imports, beside the other steps'.
import { SAY_WHAT_MUSIC_DECISION, adoptLatestGuide, sayWhatMusic } from '@docengine/channel';
// The drawing model's step (MODEL-2, SW-050).
import { SAY_WHAT_MODEL_DECISION } from '@docengine/channel';
// The finished episode's step (SW-055): its own imports, beside the other steps'.
import { SAY_WHAT_FINISH_DECISION } from '@docengine/channel';
import type { MasterResolution, SubscribeAsk } from '@docengine/core';
import type { MusicToneProfile } from '@docengine/core';

/**
 * The Say What? seed (Stage 3; every deploy runs it, after History &
 * Economics'): the channel's real configuration from its canonical profile
 * (@docengine/channel, from docs/channels/SAY_WHAT.md), its brand asset
 * registry, its own voice and its presenter.
 *
 * Channel absent: it is created with guide version 1 (the canonical guide and
 * profile, naming its stored brand assets and the cartoon look's visual
 * profile family) and autonomy L0; every brand file is registered as a library
 * asset of the channel (VECTOR or FONT, with its provenance), the channel's own
 * voice profile family (v1) is made and bound (SW-011), and the presenter's cast
 * item is imported from the vector master (SW-006). The profile's references are
 * checked as setChannelProfile checks them, with nothing pending, before anything
 * is committed. The brand files are uploaded first, under deterministic keys
 * (their role and checksum), then every row is written in one transaction: when
 * storage cannot take them, nothing is written and the seed is skipped for this
 * deploy (the next one creates the channel). A brand file missing from the image
 * is a defect of the build, and refuses the seed.
 *
 * Channel present (by its slug; or, when a person changed the slug, the one
 * channel that holds the brand set's registered files; never a second
 * Say What?): no profile change, the autonomy level and the voice binding left
 * as a person set them, and no new guide version but the look's (below). Only what is missing is filled in,
 * under the channel's lock: a brand file not registered yet (read from the image
 * only then; one missing from it is noted), the stored copy of a registered file
 * that storage lost (the same file under the same key; the row is left as it is),
 * the voice family and its binding when the channel has no voice and the seed
 * never made its family (a family it made that is no longer bound was unbound by
 * a person), the presenter's imported item when its key is free. Storage is
 * best-effort here: what it cannot check or take is noted and left for the next
 * deploy, and a file is registered only once it is stored. What does not hold
 * (a person's edit, a file of the image that differs) is noted, never fixed and
 * never a failure: a deploy fails only on a defect of the code.
 *
 * The look (the owner's decision of 2026-12-04, SW-021), after either path:
 * the channel gets the cut-out cartoon look and the look's approved style
 * anchors ONCE, as one new guide version, when its newest version still has
 * what the seed gave it. That is a channel seeded before the decision (its
 * version 1 has the first look, SAY_WHAT_FIRST_LOOK, and no anchors: the new
 * version changes the visual medium, light and shading, the style pack's
 * wording and banned looks, the storyboard's visual family, and lets short
 * words be drawn on the picture) and a channel this seed has just made (its
 * version 1 has the cartoon look already: the new version only adds the
 * anchors, which need the channel's library to exist). Version 1 is never
 * edited: whatever is pinned to it keeps it. The anchors are imported into
 * the channel's own library by checksum (the cartoon look's approved
 * drawings, CARTOON_ANCHOR_FILES). It is done once: the version it makes is
 * marked (its note names the decision), and a channel that has one is left
 * as a person has it since, as is a channel whose look is neither the first
 * look nor the cartoon look (a person's), and a channel a person made (its
 * version 1 is not the seed's). Storage that cannot take the
 * anchors, or an anchor file missing from the image, is noted and left for
 * the next deploy.
 *
 * The narrator on screen (the owner's decision SW-024, with the defaults of
 * SW-027), after the look: the channel gets the profile's narrator
 * (SAY_WHAT_NARRATOR: the presenter narrating every story from his corner)
 * ONCE, as one new guide version on top of its newest, when none of its
 * versions has had one. That is a channel seeded before the switch-on
 * (production's: v1 the first look, v2 the cartoon look, so v3); a channel
 * this seed makes from now on has him from its version 1 and needs none.
 * The earlier versions are never edited: whatever is pinned to one keeps
 * rendering without him. It is done once: the version it makes is marked
 * (its note names the decision), and a channel that has had a narrator in
 * any version is left as a person has it since (their own numbers, or none),
 * as is a channel a person made, and one whose stage a person changed (a
 * narrator needs a presenter-only stage and a presenter). Every file the
 * narrator's render needs (the vector master, its heads, poses and talking
 * mouths) must be registered and approved first, or every story render of
 * the channel would stop (KNOWN_ISSUES KI-249): one missing or awaiting the
 * owner's approval is noted and the narrator left for the next deploy.
 *
 * The sound effects (the owner's decision SW-030, with the lead's defaults),
 * after the narrator: the channel gets the profile's sfx (SAY_WHAT_SFX:
 * subtle ambience and spot effects under every story) ONCE, as one new guide
 * version on top of its newest, when none of its versions has had them. That
 * is a channel seeded before the switch-on (production's, at its narrator's
 * version); a channel this seed makes from now on has them from its version 1.
 * The earlier versions are never edited: whatever is pinned to one keeps
 * rendering without them. Done once, as the narrator is: the version is
 * marked (its note names the decision), and a channel that has had them in
 * any version is left as a person has it since (their own numbers, or none),
 * as is a channel a person made. Nothing has to be registered first: a story
 * whose sounds cannot be made renders without them and says so.
 *
 * The scenes (the owner's decision SW-031: "mostly empty images without
 * characters", "the floating words", a mascot "fully static"), after the
 * sound effects: the channel gets the profile's staging (SAY_WHAT_STAGING:
 * people in every shot, no floating words, props on the floor or a table),
 * no words on the picture (the pacing's onScreenText "none") and the living
 * narrator (narrator.motion "living", on the narrator its newest version has)
 * ONCE, as one new guide version on top of its newest, when none of its
 * versions has had a staging. That is a channel seeded before the switch-on
 * (production's, at its sound effects' version, so v6); a channel this seed
 * makes from now on has them from its version 1. The earlier versions are
 * never edited: whatever is pinned to one keeps rendering as it did. Done
 * once, as the sound effects are: the version is marked (its note names the
 * decision), and a channel that has had a staging in any version is left as
 * a person has it since, as is a channel a person made. A channel whose
 * newest version has no narrator (a person took him off) gets the staging
 * and the pacing, and no narrator.
 */

export const SAY_WHAT_SEED_ACTOR = 'seed';
export { SAY_WHAT_VISUAL_PRESET };
/** What the note of the guide version that gave the channel its decided look starts with: the mark that it was done (once). */
export const SAY_WHAT_LOOK_NOTE = `look ${SAY_WHAT_LOOK_DECISION.decision}`;
/** What the note of the guide version that gave the channel its narrator on screen starts with (SW-024). */
export const SAY_WHAT_NARRATOR_NOTE = `narrator ${SAY_WHAT_NARRATOR_DECISION.decision}`;
/** What the note of the guide version that gave the channel its sound effects starts with (SW-030). */
export const SAY_WHAT_SFX_NOTE = `sfx ${SAY_WHAT_SFX_DECISION.decision}`;
/** What the note of the guide version that gave the channel its scenes with people, no floating words and the living narrator starts with (SW-031). */
export const SAY_WHAT_SCENES_NOTE = `scenes ${SAY_WHAT_SCENES_DECISION.decision}`;
/**
 * Say What?'s sound effects as guide v7 gives them (the owner on 2026-12-06): SOUND-2's "a little more flair" ("maybe a
 * little more flair sound effects and music and it's finished"), reworked by SOUND-3 after the owner heard it ("they
 * need to make sense and fit the script and story ... it can be behind the talking aslong as it's not to loud"):
 * every spot effect on the words or the action it illustrates, playing under the narrator's words 20 dB under the
 * voice (sfx/flair.ts SPOT_OVER_SPEECH_DB) or a little louder, 16 dB under it, wholly in a pause; the ambience beds
 * 26 dB under the voice under speech and 18 dB between it; up to 6 spot effects a minute as a ceiling (none when the
 * words name nothing to hear), never two within 2 s; a whoosh only on a cut to a new place or time, an impact only on
 * the twist, no pops. The fades, the tolerance (2 dB, so a spot under the words is never louder than 18 dB under the
 * voice, one in a pause than 14, a bed under speech than 24) and the clear start of each section are SW-030's.
 */
export const SAY_WHAT_SFX_FLAIR = {
  ambience: { underSpeechDbBelowVoice: 26, betweenSpeechDbBelowVoice: 18 },
  spot: { dbBelowVoice: 16, maxPerMinute: 6 },
  fadeMs: { min: 300, max: 800 },
  toleranceDb: 2,
  sectionClearMs: 2500,
} as const satisfies ChannelSfx;
/** A spot effect under the narrator's words keeps this far under the voice (sfx/flair.ts SPOT_OVER_SPEECH_DB; the deploy log says it). */
export const SAY_WHAT_SFX_UNDER_WORDS_DB = 20;
/** A copy of the flair setting a profile may hold (the constant is frozen). */
export const sayWhatSfxFlair = (): ChannelSfx => JSON.parse(JSON.stringify(SAY_WHAT_SFX_FLAIR)) as ChannelSfx;
/** SW-030's numbers as SFX-1 gave them (guide v5 on production): the setting the flair version replaces, and only that one. */
export const SAY_WHAT_SFX_V1: ChannelSfx = Object.freeze({
  ambience: Object.freeze({ underSpeechDbBelowVoice: 30, betweenSpeechDbBelowVoice: 18 }),
  spot: Object.freeze({ dbBelowVoice: 20, maxPerMinute: 4 }),
  fadeMs: Object.freeze({ min: 300, max: 800 }),
  toleranceDb: 2,
  sectionClearMs: 2500,
}) as ChannelSfx;
/** What the note of the guide version that gave the channel its flair starts with (SOUND-2 and SOUND-3, on SW-030): the step's once-only mark. */
export const SAY_WHAT_SFX_FLAIR_NOTE = `sfx flair ${SAY_WHAT_SFX_DECISION.decision}`;
/** The date of the owner's words the flair answers (SOUND-2's "a little more flair", and SOUND-3's "make sense and fit the script"). */
export const SAY_WHAT_SFX_FLAIR_DATE = '2026-12-06';
/** The packages whose sound the flair version gives. */
export const SAY_WHAT_SFX_FLAIR_PACKAGE = 'SOUND-3';

/** The registry's storage folder for the brand set's files. */
const STORAGE_PREFIX = `library/brand/${SAY_WHAT_BRAND_SET.name}/v${SAY_WHAT_BRAND_SET.version}`;

export interface SeedSayWhatOptions {
  /** The deployment's voice model and output format (its configured defaults): the voice family's version 1 is made with them. */
  voice: { model: string; outputFormat: string };
  /** The root the brand files are read from, as the repository lays them out (default: brandRoot()). */
  root?: string;
}

/** What the seed did: the channel seeded (created, or filled in), or skipped for this deploy with nothing written. */
export type SayWhatSeedResult = SayWhatSeeded | SayWhatSkipped;

export interface SayWhatSeeded {
  skipped: false;
  channelId: string;
  /** The channel's slug (say-what, or the one a person changed it to). */
  slug: string;
  created: boolean;
  /** Brand files written to storage by this run (the others were found stored, or registered already). */
  uploaded: number;
  /** Brand files registered by this run. */
  registered: number;
  voiceFamilyId: string | null;
  voiceFamilyCreated: boolean;
  presenterImported: boolean;
  /** The visual profile family the channel's profile names (the cartoon preset's when the seed created the channel or gave it the look). */
  visualProfileFamilyId: string | null;
  /** The guide version this run made to give the channel its decided look (SW-021) and the look's anchors; null: none (done before, a person's look, or left for the next deploy: see the notes). */
  look: SayWhatLookChange | null;
  /** The guide version this run made to put the narrator on screen (SW-024); null: none (the channel has had one, a person's guide, or left for the next deploy: see the notes). */
  narrator: SayWhatNarratorChange | null;
  /** The guide version this run made to give the channel its sound effects (SW-030); null: none (the channel has had them, or a person's guide: see the notes). */
  sfx: SayWhatSfxChange | null;
  /** The guide version this run made to give the channel's sound effects their flair (SOUND-2); null: none (done before, a person's numbers, or no sound effects: see the notes). Absent from a result made before it. */
  sfxFlair?: SayWhatSfxChange | null;
  /** The guide version this run made to give the channel the thumbnails of SW-035 (THUMB-1); null: none (done before, a person's layouts, or a person's channel: see the notes). Absent from a result made before it. */
  thumbnails?: SayWhatThumbnailsChange | null;
  /** The guide version this run made to give the channel its era mix (SW-036, ERA-1); null: none (done before, a person's own, or a channel a person made: see the notes). Absent from a result made before it. */
  era?: SayWhatEraChange | null;
  /** The guide version this run made to mark honesty in words, not tags (SW-039, LABEL-1); null: none (done before, a person's own setting, or a channel a person made: see the notes). Absent from a result made before it. */
  labels?: SayWhatLabelsChange | null;
  /** Group members (and their poses) this run marked to be drawn again because they were drawn before LABEL-1's checks (KI-455); 0: none left. Absent from a result made before it. */
  membersMarked?: number;
  /** The guide version this run made to give the narrator his modes inside a story (SW-042, the narrator modes build); null: none (done before, a person's own, a narrator that is not the living one, or a channel a person made: see the step). Absent from a result made before it. */
  modes?: SayWhatModesChange | null;
  /** The guide version this run made to give the channel its music (SW-045, MUSIC-2), and the work it moved to it; null: none (done before, a person's own, or a channel a person made: see the step). Absent from a result made before it. */
  music?: SayWhatMusicChange | null;
  /** The guide version this run made to give the channel its drawing model and look bar (SW-050, MODEL-2), and the work it moved to it; null: none (done before, a person's own model, or a channel a person made: see the step). Absent from a result made before it. */
  drawingModel?: SayWhatModelChange | null;
  /** The guide version this run made to give the channel its finished episode (SW-055: the 2160p master and the one ask to subscribe), and the work it moved to it; null: none (done before, a person's own settings, or a channel a person made: see the step). Absent from a result made before it. */
  finish?: SayWhatFinishChange | null;
  /** The guide version this run made to give the channel its scenes with people, no floating words and the living narrator (SW-031); null: none (the channel has had them, or a person's guide: see the notes). */
  scenes: SayWhatScenesChange | null;
  /** The guide version this run made to give the channel its opening, the title flash and the spoiler-free intro (SW-033); null: none (done before, a person's opening, or a channel a person made: see the notes). Absent from a result made before it. */
  opening?: SayWhatOpeningChange | null;
  /** The guide version this run made to give the channel its one caption look (SW-041, CAPS-1); null: none (done before, a person's own, or a channel a person made: see the notes). Absent from a result made before it. */
  captions?: SayWhatCaptionsChange | null;
  /**
   * What was found and left as it is (a person's change, storage that could not be used, a file missing from the
   * image), and what this run filled in or gave the channel (the deploy log prints each).
   */
  notes: string[];
}

/** The one guide version the seed makes for the narrator on screen. */
export interface SayWhatNarratorChange {
  /** The new guide version's number. */
  version: number;
  /** The profile's narrator it carries (SAY_WHAT_NARRATOR). */
  narrator: ChannelNarrator;
}

/** The one guide version the seed makes for the sound effects. */
export interface SayWhatSfxChange {
  /** The new guide version's number. */
  version: number;
  /** The profile's sound effects it carries (SAY_WHAT_SFX). */
  sfx: ChannelSfx;
}

/** The one guide version the seed makes for the scenes (SW-031). */
export interface SayWhatScenesChange {
  /** The new guide version's number. */
  version: number;
  /** The profile's staging it carries (SAY_WHAT_STAGING). */
  staging: ChannelStaging;
  /** The narrator's motion it carries ("living"); null: the version has no narrator (a person took him off). */
  narratorMotion: ChannelNarrator['motion'] | null;
}

/** The one guide version the seed makes for the opening (SW-033). */
export interface SayWhatOpeningChange {
  /** The new guide version's number. */
  version: number;
  /** The anthology format it carries, with the title flash and the intro (withSayWhatOpening). */
  format: ChannelFormat;
}

/** The one guide version the seed makes for the look. */
export interface SayWhatLookChange {
  /** The new guide version's number. */
  version: number;
  /** The look itself changed (a channel seeded with the first look); false: only the anchors were added (a channel just made). */
  lookChanged: boolean;
  anchors: { character: string; set: string };
}

/** Nothing of Say What? was written this deploy, and why (the next deploy tries again). */
export interface SayWhatSkipped {
  skipped: true;
  reason: string;
  /** Set when the channel exists and a person archived it: it is left as it is on every deploy, until it is brought back. */
  archived?: true;
}

/** A brand file read from disk, ready to store and register. */
interface ReadFile {
  file: BrandFile;
  bytes: Uint8Array;
  sha256: string;
  storageKey: string;
  width: number | null;
  height: number | null;
  viewBox: string | null;
  licenceFile: { path: string; sha256: string } | null;
}

const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const json = (v: unknown) => v as Prisma.InputJsonValue;
const message = (err: unknown) => (err instanceof Error ? err.message : String(err));
/** An outside service's error, kept short for a note. */
const errText = (err: unknown) => message(err).slice(0, 300);

/**
 * The folder that holds the brand files as the repository lays them out: the first of the folders from each start up
 * to the filesystem's root that has them. The starts are this module's own folder (the source tree, or the API's
 * bundle in /app/apps/api/dist) and the working directory. A clear error names every folder it looked in.
 */
export function brandRoot(starts: readonly string[] = [dirname(fileURLToPath(import.meta.url)), process.cwd()]): string {
  const probe = SAY_WHAT_BRAND_FILES[0]!.path;
  const looked: string[] = [];
  for (const start of starts) {
    for (let dir = resolve(start); ; dir = dirname(dir)) {
      if (!looked.includes(dir)) looked.push(dir);
      if (existsSync(join(dir, probe))) return dir;
      if (dirname(dir) === dir) break;
    }
  }
  throw new Error(`The Say What? brand files are not here: looked for ${probe} in ${looked.join(', ')}`);
}

/** The SVG's own size: its root's viewBox ("min-x min-y width height"). */
function viewBoxOf(svg: string): { viewBox: string; width: number; height: number } | null {
  const root = /<svg\b[^>]*>/.exec(svg)?.[0];
  const m = root ? /\bviewBox="\s*(-?[\d.]+)[\s,]+(-?[\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)\s*"/.exec(root) : null;
  if (!m) return null;
  return { viewBox: `${m[1]} ${m[2]} ${m[3]} ${m[4]}`, width: Math.round(Number(m[3])), height: Math.round(Number(m[4])) };
}

async function readUnder(root: string, path: string): Promise<Uint8Array> {
  try {
    return new Uint8Array(await readFile(join(root, path)));
  } catch (err) {
    throw new Error(`The Say What? brand file ${path} cannot be read under ${root} (${message(err)})`);
  }
}

/** One brand file read from under `root` and checked: an SVG has its viewBox, a font its licence file. */
async function readBrandFile(root: string, file: BrandFile): Promise<ReadFile> {
  const bytes = await readUnder(root, file.path);
  const sum = sha256(bytes);
  let box: ReturnType<typeof viewBoxOf> = null;
  if (file.kind === 'VECTOR') {
    box = viewBoxOf(new TextDecoder().decode(bytes));
    if (!box) throw new Error(`${file.path} has no viewBox on its root <svg>: it is not a brand vector file`);
  }
  const licenceFile = file.licenceFile ? { path: file.licenceFile, sha256: sha256(await readUnder(root, file.licenceFile)) } : null;
  const ext = file.kind === 'VECTOR' ? 'svg' : 'ttf';
  return { file, bytes, sha256: sum, storageKey: `${STORAGE_PREFIX}/${file.role}.${sum.slice(0, 16)}.${ext}`, width: box?.width ?? null, height: box?.height ?? null, viewBox: box?.viewBox ?? null, licenceFile };
}

/** What storing a batch did: the files now stored (found stored, or written), how many it wrote, and the first failure (it stops there). */
interface Stored {
  stored: ReadFile[];
  written: number;
  failure: string | null;
}

/** Stores each file that is not stored yet under its key (a retry finds the earlier run's uploads); stops at storage's first failure. */
async function storeFiles(storage: StorageProvider, files: readonly ReadFile[]): Promise<Stored> {
  const stored: ReadFile[] = [];
  let written = 0;
  for (const f of files) {
    try {
      const have = await storage.head(f.storageKey);
      if (!have || have.size !== f.bytes.byteLength) {
        await storage.put(f.storageKey, f.bytes, { contentType: f.file.mimeType, metadata: { role: f.file.role, sha256: f.sha256 } });
        written++;
      }
      stored.push(f);
    } catch (err) {
      return { stored, written, failure: `${f.storageKey}: ${errText(err)}` };
    }
  }
  return { stored, written, failure: null };
}

/**
 * Stores again each registered file of the set whose stored copy is gone (checked with the row's own key and size),
 * from this image's file when it is the registered file (the same checksum); stops at storage's first failure.
 */
async function restoreLost(storage: StorageProvider, root: string, registry: ReadonlyMap<string, RegisteredBrandAsset>, notes: string[]): Promise<{ written: number; failure: string | null }> {
  let written = 0;
  for (const file of SAY_WHAT_BRAND_FILES) {
    const row = registry.get(file.role);
    if (!row) continue;
    try {
      const have = await storage.head(row.storageKey);
      if (have && (row.sizeBytes === null || have.size === row.sizeBytes)) continue;
    } catch (err) {
      return { written, failure: `${row.storageKey}: ${errText(err)}` };
    }
    let f: ReadFile;
    try {
      f = await readBrandFile(root, file);
    } catch (err) {
      notes.push(`The stored copy of ${file.role} (${row.storageKey}) is gone and cannot be stored again: ${message(err)}`);
      continue;
    }
    if (f.sha256 !== row.checksumSha256) {
      notes.push(`The stored copy of ${file.role} (${row.storageKey}) is gone, and this image's ${file.path} is not the registered file (another checksum): it is not stored again`);
      continue;
    }
    try {
      await storage.put(row.storageKey, f.bytes, { contentType: file.mimeType, metadata: { role: file.role, sha256: f.sha256 } });
      written++;
    } catch (err) {
      return { written, failure: `${row.storageKey}: ${errText(err)}` };
    }
  }
  return { written, failure: null };
}

/** The registry's provenance of a file. */
function metadataOf(f: ReadFile): BrandAssetMetadata {
  return {
    registry: BRAND_REGISTRY,
    role: f.file.role,
    brandSet: SAY_WHAT_BRAND_SET.name,
    version: SAY_WHAT_BRAND_SET.version,
    licence: f.file.licence,
    ...(f.licenceFile ? { licenceFile: f.licenceFile } : {}),
    source: f.file.path,
    approval: f.file.approval,
    ...(f.file.approvedBy ? { approvedBy: `${f.file.approvedBy.decision} (${f.file.approvedBy.date})` } : {}),
    ...(f.file.approvedBy && 'words' in f.file.approvedBy && typeof f.file.approvedBy.words === 'string' ? { ownerWords: f.file.approvedBy.words } : {}),
    ...(f.file.role === brandRole.mascotMaster ? { castImport: VECTOR_MASTER_IMPORT } : {}),
    ...(f.viewBox ? { viewBox: f.viewBox } : {}),
  };
}

async function register(tx: Tx, channelId: string, f: ReadFile, id: string, mock: boolean): Promise<void> {
  await tx.mediaAsset.create({
    data: {
      id,
      channelId,
      projectId: null,
      kind: f.file.kind,
      storageKey: f.storageKey,
      mimeType: f.file.mimeType,
      sizeBytes: BigInt(f.bytes.byteLength),
      width: f.width,
      height: f.height,
      checksumSha256: f.sha256,
      provider: 'brand',
      isMock: mock,
      metadata: json(metadataOf(f)),
    },
  });
}

/** The voice provider's name and how its settings are normalised (from its descriptors: no provider is configured or called). */
const VOICE_SETTINGS = { info: { kind: 'VOICE', name: SAY_WHAT_VOICE.provider, mock: false, rates: [] } satisfies ProviderInfo, normalizeSettings: (input: Readonly<Record<string, unknown>>) => normalizeVoiceSettings(ELEVENLABS_SETTINGS, input) };

/** The channel's own voice family with its version 1 (SW-011), in the seed's transaction. */
async function makeVoiceFamily(tx: Tx, voice: SeedSayWhatOptions['voice']): Promise<string> {
  const config: EffectiveVoiceConfig = {
    ...structuredClone(DEFAULT_VOICE_PROFILE_CONFIG),
    strategy: SAY_WHAT_VOICE.strategy,
    providerSettings: VOICE_SETTINGS.normalizeSettings({}).settings,
    provider: SAY_WHAT_VOICE.provider,
    voiceId: SAY_WHAT_VOICE.voiceId,
    model: voice.model,
    language: SAY_WHAT_VOICE.language,
    outputFormat: voice.outputFormat,
  };
  const row = await createProfileFamilyIn(tx, VOICE_SETTINGS, { name: SAY_WHAT_VOICE.familyName, description: SAY_WHAT_VOICE.description, notes: SAY_WHAT_VOICE.notes, config }, SAY_WHAT_SEED_ACTOR);
  return row.familyId!;
}

/** The family this seed made for the channel (by who made it and its first version's voice), even renamed. */
const seededFamily = (tx: Tx) =>
  tx.voiceProfileFamily.findFirst({ where: { createdBy: SAY_WHAT_SEED_ACTOR, versions: { some: { version: 1, provider: SAY_WHAT_VOICE.provider, voiceId: SAY_WHAT_VOICE.voiceId } } }, orderBy: { createdAt: 'asc' }, select: { id: true, name: true } });

const presenterImport = (channelId: string, styleGuideId: string, master: PresenterImport['master'], presenter: { castKey: string; name: string; look: string | null }): PresenterImport => ({
  channelId,
  styleGuideId,
  castKey: presenter.castKey,
  name: presenter.name,
  description: presenter.look ?? SAY_WHAT_PRESENTER.look,
  features: SAY_WHAT_PRESENTER_LOOK.features,
  costume: SAY_WHAT_PRESENTER_LOOK.costume,
  master,
});

const TX = { timeout: 60_000, maxWait: 15_000 };

/** Where Say What? is: its channel (with what finding it says), absent, or several channels that hold its brand set (left alone). */
type Found = { kind: 'channel'; id: string; slug: string; notes: string[] } | { kind: 'absent' } | { kind: 'ambiguous'; reason: string };

/** The channel by its slug, else the one channel that holds the brand set's registered files (a person changed its slug). */
async function findSayWhat(db: Database): Promise<Found> {
  const bySlug = await db.channel.findUnique({ where: { slug: SAY_WHAT_CHANNEL.slug }, select: { id: true, slug: true } });
  if (bySlug) return { kind: 'channel', ...bySlug, notes: [] };
  const rows = await db.mediaAsset.findMany({
    where: { projectId: null, channelId: { not: null }, AND: [{ metadata: { path: ['registry'], equals: BRAND_REGISTRY } }, { metadata: { path: ['brandSet'], equals: SAY_WHAT_BRAND_SET.name } }] },
    distinct: ['channelId'],
    select: { channel: { select: { id: true, slug: true } } },
  });
  const holders = rows.flatMap((r) => (r.channel ? [r.channel] : [])).sort((a, b) => a.slug.localeCompare(b.slug));
  if (!holders.length) return { kind: 'absent' };
  if (holders.length === 1) {
    const [c] = holders as [{ id: string; slug: string }];
    return { kind: 'channel', ...c, notes: [`The channel's slug is "${c.slug}" (a person changed it from "${SAY_WHAT_CHANNEL.slug}"): it holds the brand set's registered files, so it is filled in as Say What?, and no second channel is made`] };
  }
  return { kind: 'ambiguous', reason: `the brand set's registered files are in ${holders.length} channels (${holders.map((c) => `"${c.slug}"`).join(', ')}) and none has the slug "${SAY_WHAT_CHANNEL.slug}": they are left as they are, and no channel is made` };
}

/** Seeds Say What? (idempotent; see the module's comment). */
export async function seedSayWhat(db: Database, storage: StorageProvider, opts: SeedSayWhatOptions): Promise<SayWhatSeedResult> {
  const root = opts.root ?? brandRoot();
  for (let attempt = 0; ; attempt++) {
    const found = await findSayWhat(db);
    // An archived channel is left completely alone: nothing registered, no voice family, no presenter, no guide version.
    if (found.kind === 'channel' && (await db.channel.findUnique({ where: { id: found.id }, select: { status: true } }))?.status === 'ARCHIVED') {
      return { skipped: true, archived: true, reason: 'the channel is archived: it is left as it is until it is brought back' };
    }
    if (found.kind === 'channel') return withFinish(db, await withDrawingModel(db, await withMusic(db, await withNarratorModes(db, await withCaptionLook(db, await withRedrawnMembers(db, await withSpokenLabels(db, await withEraMix(db, await withThumbnails(db, storage, root, await withOpening(db, await withSfxFlair(db, await withScenes(db, await withSfx(db, await withNarrator(db, await withLook(db, storage, await complete(db, storage, opts, root, found))))))))))))))));
    if (found.kind === 'ambiguous') return { skipped: true, reason: found.reason };
    // The channel absent: it is made with every file of the set (one missing from the image is a defect of the build).
    const files: ReadFile[] = [];
    for (const file of SAY_WHAT_BRAND_FILES) files.push(await readBrandFile(root, file));
    let created: SayWhatSeedResult;
    try {
      created = await create(db, storage, opts, files);
    } catch (err) {
      // Created at the same time by another deploy (the slug is taken now): fill theirs in instead.
      if (attempt === 0 && err instanceof ConflictError && (await findSayWhat(db)).kind === 'channel') continue;
      throw err;
    }
    return withFinish(db, await withDrawingModel(db, await withMusic(db, await withNarratorModes(db, await withCaptionLook(db, await withRedrawnMembers(db, await withSpokenLabels(db, await withEraMix(db, await withThumbnails(db, storage, root, await withOpening(db, await withSfxFlair(db, await withScenes(db, await withSfx(db, await withNarrator(db, await withLook(db, storage, created)))))))))))))));
  }
}

/** The channel absent: everything, in one transaction, after the uploads (skipped, with nothing written, when storage cannot take them). */
async function create(db: Database, storage: StorageProvider, opts: SeedSayWhatOptions, files: readonly ReadFile[]): Promise<SayWhatSeedResult> {
  const { written: uploaded, failure } = await storeFiles(storage, files);
  if (failure) return { skipped: true, reason: `storage could not take its brand files (${failure}): nothing of it was written, and the next deploy creates it` };
  const ids = new Map(files.map((f) => [f.file.role, randomUUID()]));
  const master = files.find((f) => f.file.role === brandRole.mascotMaster)!;
  return db.$transaction(async (tx) => {
    const visual = await ensureVisualPreset(tx, SAY_WHAT_VISUAL_PRESET, SAY_WHAT_SEED_ACTOR);
    // The sound effects with their flair from version 1 (SOUND-2): the canonical profile still holds SW-030's first numbers.
    const profile = { ...sayWhatProfile({ assets: ids, visualProfileFamilyId: visual.id }), sfx: sayWhatSfxFlair() };
    const guide = await createChannel(tx, { ...SAY_WHAT_CHANNEL, guide: sayWhatGuide(profile) }, SAY_WHAT_SEED_ACTOR);
    const channel = { id: guide.channelId, slug: guide.channelSlug };
    for (const f of files) await register(tx, channel.id, f, ids.get(f.file.role)!, storage.info.mock);
    const voiceFamilyId = await makeVoiceFamily(tx, opts.voice);
    await tx.channel.update({ where: { id: channel.id }, data: { voiceProfileFamilyId: voiceFamilyId } });
    await importPresenterMaster(tx, presenterImport(channel.id, guide.guideId, { assetId: ids.get(master.file.role)!, width: master.width!, height: master.height!, source: master.file.path }, SAY_WHAT_PRESENTER));
    // What setChannelProfile would check, with nothing left pending: the brand assets, the look, the presenter.
    const pending = await checkProfileReferences(tx, channel, guide.content.profile);
    if (pending.length) throw new ConflictError(`The Say What? seed would leave the profile incomplete: ${pending.join('; ')}`);
    return { skipped: false as const, channelId: channel.id, slug: channel.slug, created: true, uploaded, registered: files.length, voiceFamilyId, voiceFamilyCreated: true, presenterImported: true, visualProfileFamilyId: visual.id, look: null, narrator: null, sfx: null, scenes: null, notes: [] };
  }, TX);
}

/** The channel present: only what is missing, never the profile, the autonomy level or a person's voice choice (the look's one version is withLook's). */
async function complete(db: Database, storage: StorageProvider, opts: SeedSayWhatOptions, root: string, found: { id: string; slug: string; notes: string[] }): Promise<SayWhatSeeded> {
  const notes = [...found.notes];
  const before = await channelBrandAssets(db, found.id);
  // Only the files to register are read (one missing from the image is noted and left unregistered).
  const toStore: ReadFile[] = [];
  for (const file of SAY_WHAT_BRAND_FILES.filter((f) => !before.has(f.role))) {
    try {
      toStore.push(await readBrandFile(root, file));
    } catch (err) {
      notes.push(`${message(err)}: ${file.role} is left unregistered`);
    }
  }
  // Storage, best-effort: the files to register first, then the stored copies of the registered ones.
  const fresh = await storeFiles(storage, toStore);
  let uploaded = fresh.written;
  let failure = fresh.failure;
  if (!failure) {
    const restored = await restoreLost(storage, root, before, notes);
    if (restored.written) notes.push(`${restored.written} registered brand file(s) were missing from storage and were stored again under their keys`);
    uploaded += restored.written;
    failure = restored.failure;
  }
  if (failure) notes.push(`Storage could not be checked or written (${failure}): left for the next deploy`);

  return db.$transaction(async (tx) => {
    // The channel's lock first (as every guide write takes it): a seed run at the same time waits, then finds this one's
    // rows, so nothing is registered, made or imported twice.
    await tx.$queryRaw`SELECT id FROM channels WHERE id = ${found.id}::uuid FOR UPDATE`;
    const registered = await channelBrandAssets(tx, found.id);
    // Only files now stored, and not registered meanwhile; a key another asset holds is left to that asset.
    const added: string[] = [];
    for (const f of fresh.stored) {
      if (registered.has(f.file.role)) continue;
      const holder = await tx.mediaAsset.findUnique({ where: { storageKey: f.storageKey }, select: { id: true, channel: { select: { slug: true } } } });
      if (holder) {
        notes.push(`${f.file.role}: its key ${f.storageKey} is held by asset ${holder.id}${holder.channel ? ` of the channel "${holder.channel.slug}"` : ''}: left as it is`);
        continue;
      }
      await register(tx, found.id, f, randomUUID(), storage.info.mock);
      added.push(f.file.role);
    }
    if (added.length) notes.push(`${added.length} brand file(s) registered (${added.join(', ')}); the channel's profile is a person's, so it names them only once they set it`);
    const registry = added.length ? await channelBrandAssets(tx, found.id) : registered;
    const channel = await tx.channel.findUniqueOrThrow({ where: { id: found.id }, select: { id: true, slug: true, voiceProfileFamilyId: true } });
    const guide = await getEffectiveGuide(tx, found.id);
    const profile = guide.content.profile;

    let voiceFamilyId = channel.voiceProfileFamilyId;
    let voiceFamilyCreated = false;
    if (!voiceFamilyId) {
      const made = await seededFamily(tx);
      if (made) notes.push(`The channel has no voice bound; its family "${made.name}" exists, so a person unbound it: left as it is`);
      else {
        voiceFamilyId = await makeVoiceFamily(tx, opts.voice);
        voiceFamilyCreated = true;
        await tx.channel.update({ where: { id: found.id }, data: { voiceProfileFamilyId: voiceFamilyId } });
      }
    }

    let presenterImported = false;
    const presenter = profile.identity.presenter;
    if (!presenter) notes.push('The profile names no presenter: no cast item imported');
    else {
      const row = await tx.castCharacter.findUnique({ where: { channelId_key: { channelId: found.id, key: presenter.castKey } }, include: { baseAsset: { select: { kind: true, channelId: true, metadata: true } } } });
      if (row && !isImportedVectorMaster(row, found.id)) {
        // Never taken from the row, whatever its status: it is a person's.
        notes.push(`The presenter's key ${presenter.castKey} is held by a painted row (${row.status}), which never counts as the presenter (KI-57) and keeps the vector master from being imported. ${PAINTED_ROW_FREES_KEY}; the next deploy then imports the master`);
      } else if (!row) {
        // The registered master's own values (its asset, size and source), whatever this image's file is now.
        const master = registry.get(brandRole.mascotMaster);
        if (!master) notes.push('The vector master is not registered yet: the presenter is imported once it is');
        else if (!master.width || !master.height) notes.push(`The registered vector master ${master.assetId} has no size: the presenter is not imported`);
        else {
          try {
            await importPresenterMaster(tx, presenterImport(found.id, guide.guideId, { assetId: master.assetId, width: master.width, height: master.height, source: master.source ?? 'the registered vector master' }, presenter));
            presenterImported = true;
          } catch (err) {
            if (!(err instanceof ConflictError)) throw err;
            notes.push(`The presenter is not imported: ${err.message}`);
          }
        }
      }
    }
    // The profile is a person's: whatever it names that does not hold is reported (all of it), never fixed here.
    const problems = await profileReferenceProblems(tx, channel, profile);
    notes.push(...problems.pending.map((p) => `Pending: ${p}`), ...problems.refused.map((e) => `The profile's reference does not hold: ${e.message}`));
    return { skipped: false as const, channelId: found.id, slug: channel.slug, created: false, uploaded, registered: added.length, voiceFamilyId, voiceFamilyCreated, presenterImported, visualProfileFamilyId: profile.visual.visualProfileFamilyId, look: null, narrator: null, sfx: null, scenes: null, notes };
  }, TX);
}

// ── The look (SW-021) ────────────────────────────────────────────────────────

type Content = ChannelStyleGuideContent;

/** The look the seed first gave the channel (before SW-021), untouched: its medium, light, shading and the style pack's wording. */
const hasFirstLook = (c: Content): boolean => {
  const v = c.profile.visual;
  const first = SAY_WHAT_FIRST_LOOK;
  return v.medium === first.visual.medium && v.lighting === first.visual.lighting && v.shading === first.visual.shading && c.visualStyle.promptFragment === first.stylePack.promptFragment;
};

/** The decided look: the cartoon's medium, light, shading and wording. */
const hasCartoonLook = (c: Content): boolean => {
  const v = c.profile.visual;
  return v.medium === SAY_WHAT_LOOK.visual.medium && v.lighting === SAY_WHAT_LOOK.visual.lighting && v.shading === SAY_WHAT_LOOK.visual.shading && c.visualStyle.promptFragment === SAY_WHAT_STYLE_PACK.promptFragment;
};

const anchored = (c: Content): boolean => !!c.visualStyle.anchors.character && !!c.visualStyle.anchors.set;

/** What the look step would do to a guide version: give it the look (and the anchors), only add the anchors, or nothing (and why, when that is worth a note). */
function lookPlan(c: Content): { kind: 'look' | 'anchors' } | { kind: 'none'; note: string | null } {
  if (hasFirstLook(c)) return { kind: 'look' };
  if (hasCartoonLook(c)) return anchored(c) ? { kind: 'none', note: null } : { kind: 'anchors' };
  return { kind: 'none', note: `The channel's look is a person's (neither the look the seed first gave it nor the cartoon look decided on ${SAY_WHAT_LOOK_DECISION.date}, ${SAY_WHAT_LOOK_DECISION.decision}): left as it is` };
}

/** An approved anchor drawing in the channel's library (imported once, by checksum), its stored copy in place. */
async function anchorAsset(db: Database | Tx, storage: StorageProvider, channelId: string, role: 'character' | 'set'): Promise<string> {
  const bytes = new Uint8Array(await readFile(CARTOON_ANCHOR_FILES[role]));
  const asset = await importStyleAnchor(db, storage, channelId, bytes, role);
  // An anchor imported by an earlier run whose stored copy is gone is stored again under its key.
  const have = await storage.head(asset.storageKey);
  if (!have || have.size !== bytes.byteLength) await storage.put(asset.storageKey, bytes, { contentType: asset.mimeType, metadata: { library: channelId } });
  return asset.id;
}

/**
 * The look's one guide version (see the module's comment): decided on the
 * channel's newest version, and decided again under the channel's lock, so
 * two deploys at once make it once. Never a failure of the deploy: what
 * cannot be done now is noted and left for the next one.
 */
async function withLook(db: Database, storage: StorageProvider, seeded: SayWhatSeedResult): Promise<SayWhatSeedResult> {
  if (seeded.skipped) return seeded;
  const notes = [...seeded.notes];
  const done = (look: SayWhatLookChange | null, visualProfileFamilyId = seeded.visualProfileFamilyId): SayWhatSeeded => ({ ...seeded, look, visualProfileFamilyId, notes });
  const channelId = seeded.channelId;
  const before = await getEffectiveGuide(db, channelId);
  const plan = lookPlan(before.content);
  if (plan.kind === 'none') {
    if (plan.note) notes.push(plan.note);
    return done(null);
  }
  // Only a channel the seed made (its version 1 is the seed's): a channel a person made keeps its guide as they wrote it.
  const first = await db.channelStyleGuide.findFirst({ where: { channelId, version: 1 }, select: { createdBy: true } });
  if (first?.createdBy !== SAY_WHAT_SEED_ACTOR) {
    if (plan.kind === 'look') notes.push(`The channel was made by a person, not by the seed: its look (${SAY_WHAT_LOOK_DECISION.decision}) is theirs to set, and is left as it is`);
    return done(null);
  }
  // Once: the version that gave the channel its look is marked, and whatever a person made of it since is theirs.
  const marked = await db.channelStyleGuide.findFirst({ where: { channelId, createdBy: SAY_WHAT_SEED_ACTOR, note: { startsWith: SAY_WHAT_LOOK_NOTE } }, orderBy: { version: 'asc' }, select: { version: true } });
  if (marked) {
    notes.push(`The seed gave the channel its look in guide v${marked.version} (${SAY_WHAT_LOOK_DECISION.decision}); its newest version (v${before.version}) differs, a person's change: left as it is`);
    return done(null);
  }
  let anchors: { character: string; set: string };
  try {
    // Under the channel's lock, so two deploys at once import each drawing once.
    anchors = await db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM channels WHERE id = ${channelId}::uuid FOR UPDATE`;
      return { character: await anchorAsset(tx, storage, channelId, 'character'), set: await anchorAsset(tx, storage, channelId, 'set') };
    }, TX);
  } catch (err) {
    notes.push(`The cartoon look's style anchors could not be read or stored (${errText(err)}): the channel's look (${SAY_WHAT_LOOK_DECISION.decision}) is left for the next deploy`);
    return done(null);
  }
  // The storyboard's visual family follows the look when it is still the one the seed gave (the first look's preset).
  const cartoon = await ensureVisualPreset(db, SAY_WHAT_VISUAL_PRESET, SAY_WHAT_SEED_ACTOR);
  const firstFamily = (await db.visualProfile.findFirst({ where: { origin: { path: ['preset'], equals: SAY_WHAT_FIRST_LOOK.visualPreset } }, orderBy: { createdAt: 'asc' }, select: { familyId: true } }))?.familyId ?? null;
  let lookChanged = false;
  let keptFamily = false;
  const revise = () =>
    reviseGuide(
    db,
    channelId,
    (content) => {
      const now = lookPlan(content);
      if (now.kind === 'none') return null;
      lookChanged = now.kind === 'look';
      const kept = content.visualStyle.anchors;
      const style = { ...content.visualStyle, anchors: { character: kept.character ?? anchors.character, set: kept.set ?? anchors.set } };
      if (now.kind === 'anchors') return { content: { ...content, visualStyle: style }, note: `${SAY_WHAT_LOOK_NOTE}: the cartoon look's approved style anchors set (the channel was made with the look)` };
      const family = content.profile.visual.visualProfileFamilyId;
      keptFamily = family !== null && family !== firstFamily && family !== cartoon.id;
      return {
        content: {
          ...content,
          visualStyle: { ...style, name: SAY_WHAT_STYLE_PACK.name, promptFragment: SAY_WHAT_STYLE_PACK.promptFragment, bannedLooks: [...SAY_WHAT_STYLE_PACK.bannedLooks] },
          // Short words on the picture (pops, banners) come with the look, unless a person set the rule since.
          pacing: content.pacing.onScreenText === SAY_WHAT_FIRST_LOOK.onScreenText ? { ...content.pacing, onScreenText: SAY_WHAT_PACING.onScreenText } : content.pacing,
          profile: { ...content.profile, visual: { ...content.profile.visual, ...SAY_WHAT_LOOK.visual, visualProfileFamilyId: keptFamily ? family : cartoon.id } },
        },
        note: `${SAY_WHAT_LOOK_NOTE}: the cut-out cartoon look and its approved style anchors (the owner's decision of ${SAY_WHAT_LOOK_DECISION.date}); the earlier versions keep the first look for whatever is pinned to them`,
      };
    },
    SAY_WHAT_SEED_ACTOR,
  );
  let guide: Awaited<ReturnType<typeof revise>>;
  try {
    guide = await revise();
  } catch (err) {
    // What a person changed (an archived visual profile, an anchor taken out of the library) is noted, never a failed deploy.
    if (!(err instanceof ConflictError || err instanceof NotFoundError)) throw err;
    notes.push(`The channel's look (${SAY_WHAT_LOOK_DECISION.decision}) could not be set: ${err.message}`);
    return done(null);
  }
  if (!guide) return done(null);
  if (keptFamily) notes.push("The profile names a visual profile family a person chose (not the first look's): kept, though the look changed");
  const set = guide.content.visualStyle.anchors;
  return done({ version: guide.version, lookChanged, anchors: { character: set.character!, set: set.set! } }, guide.content.profile.visual.visualProfileFamilyId);
}

// ── The narrator on screen (SW-024, SW-027) ─────────────────────────────────

const NARRATOR_DECIDED = `${SAY_WHAT_NARRATOR_DECISION.decision}, with the defaults of ${SAY_WHAT_NARRATOR_DECISION.defaults}`;

/** Whether a stored version's profile (as stored, any version's) has the narrator on screen. */
const hasNarrator = (profile: unknown): boolean => {
  const visual = (profile as { visual?: { narrator?: unknown } } | null)?.visual;
  return visual?.narrator !== undefined && visual.narrator !== null;
};

/**
 * Why a story render with the narrator could not draw him from the channel's registry (the files the animation job
 * fetches into its mascot folder: the vector master, its heads, poses and talking mouths): one not registered, or one
 * awaiting the owner's approval; null: every one is registered and approved.
 */
async function narratorFilesProblem(tx: Tx, channelId: string): Promise<string | null> {
  const registry = await channelBrandAssets(tx, channelId);
  let files: ReturnType<typeof presenterMascotAssets>;
  try {
    files = presenterMascotAssets(registry);
  } catch (err) {
    if (err instanceof BrandRegistryError) return err.message.replace(/^The/, 'the');
    throw err;
  }
  const roleOf = new Map([...registry.values()].map((a) => [a.assetId, a.role]));
  const awaiting = [files.master, ...Object.values(files.heads), ...Object.values(files.poses), ...Object.values(files.mouths)].filter((f) => f.awaitingApproval).map((f) => roleOf.get(f.assetId) ?? f.assetId);
  return awaiting.length ? `${awaiting.length} file(s) of the presenter's vector set await the owner's approval: ${awaiting.join(', ')}` : null;
}

/**
 * The narrator's one guide version (see the module's comment): decided and
 * made under the channel's lock, in one transaction, so two deploys at once
 * make it once. Never a failure of the deploy: what cannot be done now is
 * noted and left for the next one.
 */
async function withNarrator(db: Database, seeded: SayWhatSeedResult): Promise<SayWhatSeedResult> {
  if (seeded.skipped) return seeded;
  const notes = [...seeded.notes];
  const channelId = seeded.channelId;
  let change: SayWhatNarratorChange | null = null;
  try {
    change = await db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM channels WHERE id = ${channelId}::uuid FOR UPDATE`;
      const versions = await tx.channelStyleGuide.findMany({ where: { channelId }, orderBy: { version: 'asc' }, select: { version: true, createdBy: true, profile: true } });
      const newest = versions.at(-1);
      if (!newest) return null;
      // Once: a channel that has had a narrator in any version (given by this seed, made with him, or set by a person) is left as it is.
      const had = versions.find((v) => hasNarrator(v.profile));
      if (had) {
        if (!hasNarrator(newest.profile)) notes.push(`The channel had its narrator on screen in guide v${had.version} (${SAY_WHAT_NARRATOR_DECISION.decision}); its newest version (v${newest.version}) has none, a person's change: left as it is`);
        return null;
      }
      // Only a channel the seed made (its version 1 is the seed's): a channel a person made keeps its guide as they wrote it.
      if (versions[0]!.createdBy !== SAY_WHAT_SEED_ACTOR) {
        notes.push(`The channel was made by a person, not by the seed: its narrator on screen (${SAY_WHAT_NARRATOR_DECISION.decision}) is theirs to set, and is left as it is`);
        return null;
      }
      const { profile } = (await getEffectiveGuide(tx, channelId)).content;
      if (profile.visual.presence !== 'presenter-only' || !profile.identity.presenter) {
        const stage = profile.visual.presence !== 'presenter-only' ? `its presence is "${profile.visual.presence}"` : 'it names no presenter';
        notes.push(`The channel's stage is a person's (${stage}): the narrator on screen (${SAY_WHAT_NARRATOR_DECISION.decision}) needs a presenter-only stage and a presenter, and is left for them to set`);
        return null;
      }
      // Every file his render fetches must be registered and approved, or each story render would stop (KI-249).
      const problem = await narratorFilesProblem(tx, channelId);
      if (problem) {
        notes.push(`The narrator on screen (${SAY_WHAT_NARRATOR_DECISION.decision}) is left for the next deploy: ${problem}, and a story render with him needs every one registered and approved`);
        return null;
      }
      const guide = await reviseGuide(
        tx,
        channelId,
        (content) =>
          content.profile.visual.narrator
            ? null
            : {
                content: { ...content, profile: { ...content.profile, visual: { ...content.profile.visual, narrator: { ...SAY_WHAT_NARRATOR } } } },
                note: `${SAY_WHAT_NARRATOR_NOTE}: the presenter narrates every story from his corner of the frame (the owner's decision of ${SAY_WHAT_NARRATOR_DECISION.date}, ${NARRATOR_DECIDED}); the earlier versions keep him to his own segments for whatever is pinned to them`,
              },
        SAY_WHAT_SEED_ACTOR,
      );
      return guide ? { version: guide.version, narrator: guide.content.profile.visual.narrator! } : null;
    }, TX);
  } catch (err) {
    // What a person changed (an archived visual profile, an anchor taken out of the library) is noted, never a failed deploy.
    if (!(err instanceof ConflictError || err instanceof NotFoundError)) throw err;
    notes.push(`The narrator on screen (${SAY_WHAT_NARRATOR_DECISION.decision}) could not be set: ${err.message}`);
  }
  if (change) {
    const n = change.narrator;
    notes.push(
      `Gave the channel its narrator on screen as guide v${change.version} (${NARRATOR_DECIDED}: on screen for ${Math.round(n.targetCoverage * 100)}% of each story with a ${Math.round(n.minCoverage * 100)}% floor, ${n.height} of the frame's height, away at most ${n.maxAwayMs / 1000} s by choice); its earlier versions are unchanged, so a project pinned to one renders without him`,
    );
  }
  return { ...seeded, narrator: change, notes };
}

// ── The sound effects (SW-030) ──────────────────────────────────────────────

const SFX_DECIDED = `${SAY_WHAT_SFX_DECISION.decision}, with the lead's defaults`;

/** Whether a stored version's profile (as stored, any version's) has sound effects. */
const hasSfx = (profile: unknown): boolean => {
  const sfx = (profile as { sfx?: unknown } | null)?.sfx;
  return sfx !== undefined && sfx !== null;
};

/**
 * The sound effects' one guide version (see the module's comment): decided
 * and made under the channel's lock, in one transaction, so two deploys at
 * once make it once. Never a failure of the deploy: what cannot be done now
 * is noted and left for the next one.
 */
async function withSfx(db: Database, seeded: SayWhatSeedResult): Promise<SayWhatSeedResult> {
  if (seeded.skipped) return seeded;
  const notes = [...seeded.notes];
  const channelId = seeded.channelId;
  let change: SayWhatSfxChange | null = null;
  try {
    change = await db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM channels WHERE id = ${channelId}::uuid FOR UPDATE`;
      const versions = await tx.channelStyleGuide.findMany({ where: { channelId }, orderBy: { version: 'asc' }, select: { version: true, createdBy: true, profile: true } });
      const newest = versions.at(-1);
      if (!newest) return null;
      // Once: a channel that has had sound effects in any version (given by this seed, made with them, or set by a person) is left as it is.
      const had = versions.find((v) => hasSfx(v.profile));
      if (had) {
        if (!hasSfx(newest.profile)) notes.push(`The channel had its sound effects in guide v${had.version} (${SAY_WHAT_SFX_DECISION.decision}); its newest version (v${newest.version}) has none, a person's change: left as it is`);
        return null;
      }
      // Only a channel the seed made (its version 1 is the seed's): a channel a person made keeps its guide as they wrote it.
      if (versions[0]!.createdBy !== SAY_WHAT_SEED_ACTOR) {
        notes.push(`The channel was made by a person, not by the seed: its sound effects (${SAY_WHAT_SFX_DECISION.decision}) are theirs to set, and are left as they are`);
        return null;
      }
      const guide = await reviseGuide(
        tx,
        channelId,
        (content) =>
          content.profile.sfx
            ? null
            : {
                content: { ...content, profile: { ...content.profile, sfx: sayWhatSfxFlair() } },
                note: `${SAY_WHAT_SFX_NOTE}: subtle ambience and spot effects under every story (the owner's decision of ${SAY_WHAT_SFX_DECISION.date}, ${SFX_DECIDED}); the earlier versions keep the stories without them for whatever is pinned to them`,
              },
        SAY_WHAT_SEED_ACTOR,
      );
      return guide ? { version: guide.version, sfx: guide.content.profile.sfx! } : null;
    }, TX);
  } catch (err) {
    // What a person changed (an archived visual profile, an anchor taken out of the library) is noted, never a failed deploy.
    if (!(err instanceof ConflictError || err instanceof NotFoundError)) throw err;
    notes.push(`The sound effects (${SAY_WHAT_SFX_DECISION.decision}) could not be set: ${err.message}`);
  }
  if (change) {
    const x = change.sfx;
    notes.push(
      `Gave the channel its sound effects as guide v${change.version} (${SFX_DECIDED}: ambience ${x.ambience.underSpeechDbBelowVoice} dB under the voice under speech and ${x.ambience.betweenSpeechDbBelowVoice} dB between, spot effects ${x.spot.dbBelowVoice} dB under it and at most ${x.spot.maxPerMinute} a minute); its earlier versions are unchanged, so a project pinned to one renders without them`,
    );
  }
  return { ...seeded, sfx: change, notes };
}

// ── The opening (SW-033), after the sound effects' flair ───────────────────

/** What the note of the guide version that gave the channel its opening (the title flash and the intro) starts with. */
export const SAY_WHAT_OPENING_NOTE = `opening ${SAY_WHAT_OPENING_DECISION.decision}`;
/** The anthology's opening as the seed gave it before SW-033: a 30–60 s teaser cold open and a 20–40 s intro. */
export const SAY_WHAT_TEASER_OPENING = Object.freeze({ coldOpen: Object.freeze({ min: 30, max: 60 }), intro: Object.freeze({ min: 20, max: 40 }) });

const OPENING_DECIDED = `the owner's decision of ${SAY_WHAT_OPENING_DECISION.date}, ${SAY_WHAT_OPENING_DECISION.decision}`;

/** Whether a stored version's profile (as stored, any version's) opens any format on a title flash. */
const hasTitleFlash = (profile: unknown): boolean => {
  const formats = (profile as { editorial?: { formats?: { parts?: { part?: string; style?: string }[] }[] } } | null)?.editorial?.formats ?? [];
  return formats.some((f) => (f.parts ?? []).some((p) => p.part === 'COLD_OPEN' && p.style === 'TITLE_FLASH'));
};

/** The anthology format of a stored version's profile, if it has one. */
const anthologyOf = (profile: unknown): ChannelFormat | undefined =>
  ((profile as { editorial?: { formats?: ChannelFormat[] } } | null)?.editorial?.formats ?? []).find((f) => f.key === 'ANTHOLOGY');

/** The seed's own opening before SW-033 (the teaser, no style, and the 20–40 s intro): anything else is a person's. */
const hasSeedTeaser = (format: ChannelFormat | undefined): boolean => {
  const part = (name: string) => format?.parts.find((p) => p.part === name);
  const cold = part('COLD_OPEN');
  const intro = part('INTRO');
  const t = SAY_WHAT_TEASER_OPENING;
  return (
    !!cold && !!intro && (cold.style ?? 'TEASER') === 'TEASER' &&
    cold.seconds?.min === t.coldOpen.min && cold.seconds?.max === t.coldOpen.max &&
    intro.seconds?.min === t.intro.min && intro.seconds?.max === t.intro.max
  );
};

/**
 * The opening's one guide version (SW-033): a channel the seed made, none of whose versions has had a title flash (or
 * the seed's opening version), whose newest version still opens its anthology as the seed gave it (the teaser at
 * 30–60 s, the intro at 20–40 s), gets its anthology format through withSayWhatOpening (a 3–5 s title flash, then a
 * 15–25 s intro; every other part and format as it is), once, as a new version on top of its newest, under the
 * channel's lock. It runs after the flair, so production (at v6) gets the flair as v7 and the opening as v8: one
 * version for each decision, each marked by its note. A channel the seed makes from now on has the opening from its
 * version 1 (the canonical profile) and gets none. A person's own opening, a channel a person made, and one that has
 * had it (a person may take it out again) are left as they are; the earlier versions are never edited, so an episode
 * pitched on one keeps the teaser. A new episode is pitched on the channel's newest version (channelConfigById) and
 * snapshots its format, so every episode pitched after this deploy opens on the title flash. Never a failure of the
 * deploy.
 */
async function withOpening(db: Database, seeded: SayWhatSeedResult): Promise<SayWhatSeedResult> {
  if (seeded.skipped) return seeded;
  const notes = [...seeded.notes];
  const channelId = seeded.channelId;
  let change: SayWhatOpeningChange | null = null;
  try {
    change = await db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM channels WHERE id = ${channelId}::uuid FOR UPDATE`;
      const versions = await tx.channelStyleGuide.findMany({ where: { channelId }, orderBy: { version: 'asc' }, select: { version: true, createdBy: true, profile: true, note: true } });
      const newest = versions.at(-1);
      if (!newest) return null;
      // Once: a channel that has had a title flash in any version (given by this seed, made with it, or set by a person) is left as it is.
      if (versions.some((v) => v.note?.startsWith(SAY_WHAT_OPENING_NOTE) || hasTitleFlash(v.profile))) return null;
      if (versions[0]!.createdBy !== SAY_WHAT_SEED_ACTOR) return null;
      // Only the opening the seed gave: a person's own (other seconds, no anthology) is theirs, and the deploy log says so.
      if (!hasSeedTeaser(anthologyOf(newest.profile))) {
        notes.push(`The channel's anthology opening in guide v${newest.version} is not the one the seed gave (a ${SAY_WHAT_TEASER_OPENING.coldOpen.min}–${SAY_WHAT_TEASER_OPENING.coldOpen.max} s teaser and a ${SAY_WHAT_TEASER_OPENING.intro.min}–${SAY_WHAT_TEASER_OPENING.intro.max} s intro), a person's change: the title flash (${SAY_WHAT_OPENING_DECISION.decision}) is theirs to set, and is left as it is`);
        return null;
      }
      const guide = await reviseGuide(
        tx,
        channelId,
        (content) => {
          if (hasTitleFlash(content.profile) || !hasSeedTeaser(anthologyOf(content.profile))) return null;
          const formats = content.profile.editorial.formats.map((f) => (f.key === 'ANTHOLOGY' ? withSayWhatOpening(f) : f));
          return {
            content: { ...content, profile: { ...content.profile, editorial: { ...content.profile.editorial, formats } } },
            note: `${SAY_WHAT_OPENING_NOTE}: each episode opens on a 3–5 s title flash that reads its title, then a 15–25 s intro that spoils no story (${OPENING_DECIDED}); the earlier versions keep the teaser for whatever is pinned to them`,
          };
        },
        SAY_WHAT_SEED_ACTOR,
      );
      const format = guide ? anthologyOf(guide.content.profile) : undefined;
      return guide && format ? { version: guide.version, format } : null;
    }, TX);
  } catch (err) {
    if (!(err instanceof ConflictError || err instanceof NotFoundError)) throw err;
    notes.push(`The opening (${SAY_WHAT_OPENING_DECISION.decision}) could not be set: ${err.message}`);
  }
  if (change) {
    notes.push(
      `Gave the channel its opening as guide v${change.version} (${OPENING_DECIDED}: a 3–5 s title flash that reads the episode's title, then a 15–25 s intro that spoils no story); its earlier versions are unchanged, so an episode pitched on one keeps the teaser, and every episode pitched from now on opens on the title flash`,
    );
  }
  return { ...seeded, opening: change, notes };
}

// ── The scenes (SW-031) ─────────────────────────────────────────────────────

const SCENES_DECIDED = `${SAY_WHAT_SCENES_DECISION.decision}, the owner's notes on the first sample`;

/** Whether a stored version's profile (as stored, any version's) has a staging. */
const hasStaging = (profile: unknown): boolean => {
  const staging = (profile as { visual?: { staging?: unknown } } | null)?.visual?.staging;
  return staging !== undefined && staging !== null;
};

/**
 * The scenes' one guide version (see the module's comment): decided and made
 * under the channel's lock, in one transaction, so two deploys at once make
 * it once. Never a failure of the deploy: what cannot be done now is noted
 * and left for the next one. The living narrator it gives has his modes
 * (SW-042) with it, as the canonical profile's has, so the modes' own step
 * (withNarratorModes) makes no second version on the same deploy.
 */
async function withScenes(db: Database, seeded: SayWhatSeedResult): Promise<SayWhatSeedResult> {
  if (seeded.skipped) return seeded;
  const notes = [...seeded.notes];
  const channelId = seeded.channelId;
  let change: SayWhatScenesChange | null = null;
  try {
    change = await db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM channels WHERE id = ${channelId}::uuid FOR UPDATE`;
      const versions = await tx.channelStyleGuide.findMany({ where: { channelId }, orderBy: { version: 'asc' }, select: { version: true, createdBy: true, profile: true } });
      const newest = versions.at(-1);
      if (!newest) return null;
      // Once: a channel that has had a staging in any version (given by this seed, made with it, or set by a person) is left as it is.
      const had = versions.find((v) => hasStaging(v.profile));
      if (had) {
        if (!hasStaging(newest.profile)) notes.push(`The channel had its scenes with people and no floating words in guide v${had.version} (${SAY_WHAT_SCENES_DECISION.decision}); its newest version (v${newest.version}) has none, a person's change: left as it is`);
        return null;
      }
      // Only a channel the seed made (its version 1 is the seed's): a channel a person made keeps its guide as they wrote it.
      if (versions[0]!.createdBy !== SAY_WHAT_SEED_ACTOR) {
        notes.push(`The channel was made by a person, not by the seed: its scenes with people, no floating words and the living narrator (${SAY_WHAT_SCENES_DECISION.decision}) are theirs to set, and are left as they are`);
        return null;
      }
      const guide = await reviseGuide(
        tx,
        channelId,
        (content) => {
          if (content.profile.visual.staging) return null;
          const narrator = content.profile.visual.narrator;
          return {
            content: {
              ...content,
              pacing: { ...content.pacing, onScreenText: 'none' },
              profile: { ...content.profile, visual: { ...content.profile.visual, staging: { ...SAY_WHAT_STAGING }, ...(narrator ? { narrator: { ...narrator, ...SAY_WHAT_NARRATOR_LIVING, ...(narrator.modes ? {} : { modes: sayWhatNarratorModes() }) } } : {}) } },
            },
            note: `${SAY_WHAT_SCENES_NOTE}: people in every shot, no floating words, props on the floor or a table${narrator ? ', and the narrator alive in his corner, larger and leaning in from it, his lips following the words' : ''} (the owner's decision of ${SAY_WHAT_SCENES_DECISION.date}, ${SCENES_DECIDED}); the earlier versions keep their scenes for whatever is pinned to them`,
          };
        },
        SAY_WHAT_SEED_ACTOR,
      );
      return guide ? { version: guide.version, staging: guide.content.profile.visual.staging!, narratorMotion: guide.content.profile.visual.narrator?.motion ?? null } : null;
    }, TX);
  } catch (err) {
    // What a person changed (an archived visual profile, an anchor taken out of the library) is noted, never a failed deploy.
    if (!(err instanceof ConflictError || err instanceof NotFoundError)) throw err;
    notes.push(`The scenes with people and no floating words (${SAY_WHAT_SCENES_DECISION.decision}) could not be set: ${err.message}`);
  }
  if (change) {
    notes.push(
      `Gave the channel its scenes as guide v${change.version} (${SCENES_DECIDED}: people in every shot, no words on the picture, props on the floor or a table${change.narratorMotion ? ', the narrator larger and moving in his corner, his lips following the words' : '; the newest version has no narrator, so none is given one'}); its earlier versions are unchanged, so a project pinned to one renders as it did`,
    );
  }
  return { ...seeded, scenes: change, notes };
}

// ── The sound effects' flair (SOUND-2, on SW-030) ───────────────────────────

const FLAIR_DECIDED = `the owner's words of ${SAY_WHAT_SFX_FLAIR_DATE}, "a little more flair" and "make sure they make sense and fit the script and story", with the lead's numbers (SOUND-2, ${SAY_WHAT_SFX_FLAIR_PACKAGE})`;

const sameSfx = (a: unknown, b: ChannelSfx): boolean => {
  const x = a as ChannelSfx | null | undefined;
  return (
    !!x &&
    x.ambience?.underSpeechDbBelowVoice === b.ambience.underSpeechDbBelowVoice &&
    x.ambience?.betweenSpeechDbBelowVoice === b.ambience.betweenSpeechDbBelowVoice &&
    x.spot?.dbBelowVoice === b.spot.dbBelowVoice &&
    x.spot?.maxPerMinute === b.spot.maxPerMinute &&
    x.fadeMs?.min === b.fadeMs.min &&
    x.fadeMs?.max === b.fadeMs.max &&
    x.toleranceDb === b.toleranceDb &&
    x.sectionClearMs === b.sectionClearMs
  );
};

/**
 * The flair's one guide version: a channel whose newest version still has SW-030's first numbers as the seed gave them
 * (SAY_WHAT_SFX_V1: production's v5 and v6) gets SAY_WHAT_SFX_FLAIR, once, as a new version on top of its newest
 * (production: v7), under the channel's lock. A channel that has had the flair version, whose numbers a person
 * changed, whose newest version has no sound effects, or that a person made, is left as it is; the earlier versions
 * are never edited, so a project pinned to one keeps SW-030's subtle mix. A channel the seed makes from now on, or
 * one given its sound effects only now, has the flair numbers already. Never a failure of the deploy.
 */
async function withSfxFlair(db: Database, seeded: SayWhatSeedResult): Promise<SayWhatSeedResult> {
  if (seeded.skipped) return seeded;
  const notes = [...seeded.notes];
  const channelId = seeded.channelId;
  let change: SayWhatSfxChange | null = null;
  try {
    change = await db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM channels WHERE id = ${channelId}::uuid FOR UPDATE`;
      const versions = await tx.channelStyleGuide.findMany({ where: { channelId }, orderBy: { version: 'asc' }, select: { version: true, createdBy: true, profile: true, note: true } });
      const newest = versions.at(-1);
      if (!newest) return null;
      if (versions.some((v) => v.note?.startsWith(SAY_WHAT_SFX_FLAIR_NOTE))) return null;
      if (versions[0]!.createdBy !== SAY_WHAT_SEED_ACTOR) return null;
      // Only SW-030's first numbers, as the seed gave them: a person's own numbers (or none) are theirs.
      if (!sameSfx((newest.profile as { sfx?: unknown } | null)?.sfx, SAY_WHAT_SFX_V1)) return null;
      const guide = await reviseGuide(
        tx,
        channelId,
        (content) =>
          content.profile.sfx && sameSfx(content.profile.sfx, SAY_WHAT_SFX_V1)
            ? {
                content: { ...content, profile: { ...content.profile, sfx: sayWhatSfxFlair() } },
                note: `${SAY_WHAT_SFX_FLAIR_NOTE} ${SAY_WHAT_SFX_FLAIR_PACKAGE}: sound effects that mean something (${FLAIR_DECIDED}): each spot effect on the words or the action it illustrates, quietly under the talking or a little louder in a pause; a whoosh only on a cut to a new place or time, an impact only on the twist, no pops; the earlier versions keep SW-030's subtle mix for whatever is pinned to them`,
              }
            : null,
        SAY_WHAT_SEED_ACTOR,
      );
      return guide ? { version: guide.version, sfx: guide.content.profile.sfx! } : null;
    }, TX);
  } catch (err) {
    if (!(err instanceof ConflictError || err instanceof NotFoundError)) throw err;
    notes.push(`The sound effects' flair could not be set: ${err.message}`);
  }
  if (change) {
    const x = change.sfx;
    notes.push(
      `Gave the channel's sound effects their flair as guide v${change.version} (${FLAIR_DECIDED}: ambience ${x.ambience.underSpeechDbBelowVoice} dB under the voice under speech and ${x.ambience.betweenSpeechDbBelowVoice} dB between, spot effects on their words ${SAY_WHAT_SFX_UNDER_WORDS_DB} dB under it under the talking and ${x.spot.dbBelowVoice} dB in a pause, at most ${x.spot.maxPerMinute} a minute); its earlier versions are unchanged, so a project pinned to one keeps the subtle mix`,
    );
  }
  return { ...seeded, sfxFlair: change, notes };
}

// ── The thumbnails (SW-035, THUMB-1) ──────────────────────────────────────────

/** What the note of the guide version that gave the channel the thumbnails of SW-035 starts with. */
export const SAY_WHAT_THUMBNAILS_NOTE = `thumbnails ${SAY_WHAT_THUMBNAILS_DECISION.decision}`;

/** The one guide version the seed makes for the thumbnails (SW-035). */
export interface SayWhatThumbnailsChange {
  /** The new guide version's number. */
  version: number;
  /** The layouts it carries (SAY_WHAT_THUMBNAIL_LAYOUTS). */
  layouts: string[];
}

const THUMBNAILS_DECIDED = `the owner's drafts of ${SAY_WHAT_THUMBNAILS_DECISION.date}, ${SAY_WHAT_THUMBNAILS_DECISION.decision}`;

const sameLayouts = (a: unknown, b: readonly string[]): boolean => Array.isArray(a) && a.length === b.length && a.every((l, i) => l === b[i]);

/**
 * The costumes' vector files (SW-035) registered in the channel's brand registry as the brand set's files are, each
 * awaiting the owner's approval (the thumbnails draw them meanwhile; the Brand page shows them for approval). Only the
 * ones not registered yet are read and stored; one missing from the image, storage that fails, or a key another asset
 * holds is noted and left for the next deploy. Never a failure of the deploy.
 */
async function registerCostumes(db: Database, storage: StorageProvider, root: string, channelId: string, notes: string[]): Promise<void> {
  const before = await channelBrandAssets(db, channelId);
  const toStore: ReadFile[] = [];
  for (const file of SAY_WHAT_COSTUME_FILES.filter((f) => !before.has(f.role))) {
    try {
      toStore.push(await readBrandFile(root, file));
    } catch (err) {
      notes.push(`${message(err)}: the costume ${file.role} is left unregistered`);
    }
  }
  if (!toStore.length) return;
  const { stored, failure } = await storeFiles(storage, toStore);
  if (failure) notes.push(`Storage could not take the thumbnails' costumes (${failure}): left for the next deploy`);
  if (!stored.length) return;
  await db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM channels WHERE id = ${channelId}::uuid FOR UPDATE`;
    const registered = await channelBrandAssets(tx, channelId);
    for (const f of stored) {
      if (registered.has(f.file.role)) continue;
      const holder = await tx.mediaAsset.findUnique({ where: { storageKey: f.storageKey }, select: { id: true } });
      if (holder) {
        notes.push(`${f.file.role}: its key ${f.storageKey} is held by asset ${holder.id}: left as it is`);
        continue;
      }
      await register(tx, channelId, f, randomUUID(), storage.info.mock);
    }
  }, TX);
}

/**
 * The owner's approval of THUMB-1's eight costumes (SAY_WHAT_COSTUMES_APPROVAL, 2026-12-06, in chat), recorded on the
 * rows that a deploy registered awaiting the owner (5c99183 registered them so): under the channel's lock, each of the
 * eight whose row the seed registered from its file and that still awaits the owner becomes approved, with the
 * decision, its date and the owner's words. Once: an approved row is not touched again, a removed one stays removed,
 * the other costumes (COSTUME-2's twelve, the generated ones) and every other field are left as they are. Called from
 * withThumbnails right after the costumes are registered, so ERA-1's step after withThumbnails is untouched.
 */
async function approveCostumes(db: Database, channelId: string, notes: string[]): Promise<void> {
  const approvedBy = `${SAY_WHAT_COSTUMES_APPROVAL.decision} (${SAY_WHAT_COSTUMES_APPROVAL.date})`;
  const done = await db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM channels WHERE id = ${channelId}::uuid FOR UPDATE`;
    const registry = await channelBrandAssets(tx, channelId);
    const approved: string[] = [];
    for (const file of SAY_WHAT_COSTUME_FILES.filter((f) => f.approvedBy)) {
      const asset = registry.get(file.role);
      if (!asset || asset.source !== file.path) continue;
      const row = await tx.mediaAsset.findUnique({ where: { id: asset.assetId }, select: { metadata: true } });
      const m = (row?.metadata ?? {}) as Record<string, unknown>;
      if (m.approval !== 'awaiting-owner') continue;
      await tx.mediaAsset.update({ where: { id: asset.assetId }, data: { metadata: json({ ...m, approval: 'approved', approvedBy, ownerWords: SAY_WHAT_COSTUMES_APPROVAL.words, licence: file.licence }) } });
      approved.push(file.role.replace(/^costume\./, ''));
    }
    return approved;
  }, TX);
  if (done.length) notes.push(`Recorded the owner's approval of ${done.length} costume(s) (${approvedBy}, "${SAY_WHAT_COSTUMES_APPROVAL.words}"): ${done.join(', ')}`);
}

/**
 * The thumbnails' one guide version (SW-035): a channel the seed made whose newest version still has the layouts the
 * seed first gave it (SAY_WHAT_THUMBNAIL_LAYOUTS_V1) gets SAY_WHAT_THUMBNAIL_LAYOUTS (the banner over the painted
 * scene first, then the big reaction, then the subject), once, as a new version on top of its newest, under the
 * channel's lock. A channel that has had the thumbnails' version, whose layouts a person changed, or that a person
 * made, is left as it is; the earlier versions are never edited, so a project pinned to one keeps its thumbnails.
 * Only the layouts change: a person's other thumbnail settings (words, font, the mascot's place) are kept. A channel
 * the seed makes from now on has them already. The costumes are registered first (registerCostumes). Never a
 * failure of the deploy.
 */
async function withThumbnails(db: Database, storage: StorageProvider, root: string, seeded: SayWhatSeedResult): Promise<SayWhatSeedResult> {
  if (seeded.skipped) return seeded;
  const notes = [...seeded.notes];
  const channelId = seeded.channelId;
  await registerCostumes(db, storage, root, channelId, notes);
  await approveCostumes(db, channelId, notes);
  let change: SayWhatThumbnailsChange | null = null;
  try {
    change = await db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM channels WHERE id = ${channelId}::uuid FOR UPDATE`;
      const versions = await tx.channelStyleGuide.findMany({ where: { channelId }, orderBy: { version: 'asc' }, select: { version: true, createdBy: true, profile: true, note: true } });
      const newest = versions.at(-1);
      if (!newest) return null;
      if (versions.some((v) => v.note?.startsWith(SAY_WHAT_THUMBNAILS_NOTE))) return null;
      if (versions[0]!.createdBy !== SAY_WHAT_SEED_ACTOR) return null;
      // Only the layouts the seed first gave it: a person's own layouts are theirs.
      if (!sameLayouts((newest.profile as { thumbnail?: { layouts?: unknown } } | null)?.thumbnail?.layouts, SAY_WHAT_THUMBNAIL_LAYOUTS_V1)) return null;
      const guide = await reviseGuide(
        tx,
        channelId,
        (content) =>
          sameLayouts(content.profile.thumbnail.layouts, SAY_WHAT_THUMBNAIL_LAYOUTS_V1)
            ? {
                content: { ...content, profile: { ...content.profile, thumbnail: { ...content.profile.thumbnail, layouts: [...SAY_WHAT_THUMBNAIL_LAYOUTS] } } },
                note: `${SAY_WHAT_THUMBNAILS_NOTE}: the thumbnails drawn as the owner's drafts (${THUMBNAILS_DECIDED}): the banner over the episode's painted scene first, then the big reaction with a topic costume, then the subject; the earlier versions keep their layouts for whatever is pinned to them`,
              }
            : null,
        SAY_WHAT_SEED_ACTOR,
      );
      return guide ? { version: guide.version, layouts: [...guide.content.profile.thumbnail.layouts] } : null;
    }, TX);
  } catch (err) {
    if (!(err instanceof ConflictError || err instanceof NotFoundError)) throw err;
    notes.push(`The thumbnails (${SAY_WHAT_THUMBNAILS_DECISION.decision}) could not be set: ${err.message}`);
  }
  if (change) notes.push(`Gave the channel its thumbnails as guide v${change.version} (${THUMBNAILS_DECIDED}: ${change.layouts.join(', ')}); its earlier versions are unchanged, so a project pinned to one keeps its thumbnails`);
  return { ...seeded, thumbnails: change, notes };
}

// ── The era mix (SW-036, ERA-1) ─────────────────────────────────────────────

/** What the note of the guide version that gave the channel its era mix starts with: the step's once-only mark. */
export const SAY_WHAT_ERA_NOTE = `era ${SAY_WHAT_ERA_DECISION.decision}`;

/** The one guide version the seed makes for the era mix (SW-036). */
export interface SayWhatEraChange {
  /** The new guide version's number. */
  version: number;
  /** The era policy it carries (SAY_WHAT_ERA). */
  era: EraPolicy;
  /** The costume rule it carries (false: the story's own time and place). */
  periodCostume: boolean;
}

const ERA_DECIDED = `the owner's words of ${SAY_WHAT_ERA_DECISION.date}, ${SAY_WHAT_ERA_DECISION.decision}`;

/** Whether a stored version's profile (as stored, any version's) has an era policy. */
const hasEraPolicy = (profile: unknown): boolean => {
  const era = (profile as { editorial?: { commissioning?: { era?: unknown } } } | null)?.editorial?.commissioning?.era;
  return era !== undefined && era !== null;
};

/**
 * The era mix's one guide version (SW-036, docs/design/ERA_MIX.md): a channel the seed made, none of whose versions
 * has had an era policy (or the seed's era version), gets SAY_WHAT_ERA in its commissioning (mixed: an episode may be
 * all modern, all historic or a mix, as its theme decides; the ideas offered spread across both bands) and costumes of
 * the story's own time and place (visual.periodCostume false, the rule it inherited from History & Economics), once,
 * as a new version on top of its newest, under the channel's lock. It runs after the thumbnails, so it is the newest
 * version on every deploy that adds it. Everything else of the newest version is kept: the look, its anchors, the
 * narrator, the sound, the opening and the thumbnails. A channel the seed makes from now on has the policy from its
 * version 1 (the canonical profile) and gets none; a channel that has had it (a person may take it out again) and a
 * channel a person made are left as they are. The earlier versions are never edited: a project pinned to one (the
 * pilot's stories and its frame) keeps its prompts, its costumes and its saved progress; an episode pitched from now on
 * snapshots the policy with its commissioning. Never a failure of the deploy.
 */
async function withEraMix(db: Database, seeded: SayWhatSeedResult): Promise<SayWhatSeedResult> {
  if (seeded.skipped) return seeded;
  const notes = [...seeded.notes];
  const channelId = seeded.channelId;
  let change: SayWhatEraChange | null = null;
  try {
    change = await db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM channels WHERE id = ${channelId}::uuid FOR UPDATE`;
      const versions = await tx.channelStyleGuide.findMany({ where: { channelId }, orderBy: { version: 'asc' }, select: { version: true, createdBy: true, profile: true, note: true } });
      if (!versions.length) return null;
      // Once: a channel that has had an era policy in any version (given by this seed, made with it, or set by a person) is left as it is.
      if (versions.some((v) => v.note?.startsWith(SAY_WHAT_ERA_NOTE) || hasEraPolicy(v.profile))) return null;
      if (versions[0]!.createdBy !== SAY_WHAT_SEED_ACTOR) return null;
      const guide = await reviseGuide(
        tx,
        channelId,
        (content) =>
          content.profile.editorial.commissioning.era
            ? null
            : {
                content: {
                  ...content,
                  profile: {
                    ...content.profile,
                    editorial: { ...content.profile.editorial, commissioning: { ...content.profile.editorial.commissioning, era: sayWhatEra() } },
                    visual: { ...content.profile.visual, periodCostume: SAY_WHAT_PERIOD_COSTUME },
                  },
                },
                note: `${SAY_WHAT_ERA_NOTE}: modern, historic or a mix, as each episode's theme decides (${ERA_DECIDED}): the topic ideas spread across the last 50 years and before, each labelled with its era; the pitch, research and commissioning prompts era-neutral; costumes, props and sounds of the story's own time and place; the earlier versions keep their prompts for whatever is pinned to them`,
              },
        SAY_WHAT_SEED_ACTOR,
      );
      const era = guide?.content.profile.editorial.commissioning.era;
      return guide && era ? { version: guide.version, era: { ...era }, periodCostume: guide.content.profile.visual.periodCostume } : null;
    }, TX);
  } catch (err) {
    if (!(err instanceof ConflictError || err instanceof NotFoundError)) throw err;
    notes.push(`The era mix (${SAY_WHAT_ERA_DECISION.decision}) could not be set: ${err.message}`);
  }
  if (change) {
    notes.push(
      `Gave the channel its era mix as guide v${change.version} (${ERA_DECIDED}: modern, historic or a mix; topic ideas spread and labelled by era; costumes of the story's own time and place); its earlier versions are unchanged, so a project pinned to one (the pilot's) keeps its prompts, and every episode pitched from now on reads the policy`,
    );
  }
  return { ...seeded, era: change, notes };
}

// ── Honesty in words (SW-039, LABEL-1) ──────────────────────────────────────

/** What the note of the guide version that made the channel's honesty labels spoken starts with: the step's once-only mark. */
export const SAY_WHAT_LABELS_NOTE = `labels ${SAY_WHAT_LABELS_DECISION.decision}`;

/** The one guide version the seed makes for the spoken honesty labels (SW-039). */
export interface SayWhatLabelsChange {
  /** The new guide version's number. */
  version: number;
  /** The setting it carries (SAY_WHAT_HONESTY_LABELS, 'spoken'). */
  honestyLabels: HonestyLabels;
}

const LABELS_DECIDED = `the owner's words of ${SAY_WHAT_LABELS_DECISION.date}, ${SAY_WHAT_LABELS_DECISION.decision}`;

/** Whether a stored version's profile (as stored, any version's) says how honesty is marked (either setting). */
const hasHonestyLabels = (profile: unknown): boolean => {
  const labels = (profile as { visual?: { honestyLabels?: unknown } } | null)?.visual?.honestyLabels;
  return labels !== undefined && labels !== null;
};

/**
 * The spoken honesty labels' one guide version (SW-039, LABEL-1): a channel the seed made whose newest version says
 * nothing of honesty labels (and none of whose versions is the seed's labels version) gets visual.honestyLabels
 * 'spoken', once, as a new version on top of its newest, under the channel's lock: no "A later tale", "Reconstruction"
 * or "Imagined" tag on its story scenes, the narration says it, and the storyboard checks the words. It runs last,
 * after the era mix, so it is the newest version on every deploy that adds it. Everything else of the newest version
 * is kept. A channel the seed makes from now on has the setting from its version 1 (the canonical profile) and gets
 * none; a channel whose newest version has a setting (either: a person may set 'tag' again), a channel that has had
 * this version, and a channel a person made are left as they are. The earlier versions are never edited: a project or
 * episode pinned to one keeps its tags. Never a failure of the deploy.
 */
async function withSpokenLabels(db: Database, seeded: SayWhatSeedResult): Promise<SayWhatSeedResult> {
  if (seeded.skipped) return seeded;
  const notes = [...seeded.notes];
  const channelId = seeded.channelId;
  let change: SayWhatLabelsChange | null = null;
  try {
    change = await db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM channels WHERE id = ${channelId}::uuid FOR UPDATE`;
      const versions = await tx.channelStyleGuide.findMany({ where: { channelId }, orderBy: { version: 'asc' }, select: { version: true, createdBy: true, profile: true, note: true } });
      if (!versions.length) return null;
      if (versions[0]!.createdBy !== SAY_WHAT_SEED_ACTOR) return null;
      // Once: a channel that has had this version is left as it is (a person may have taken the setting out since).
      if (versions.some((v) => v.note?.startsWith(SAY_WHAT_LABELS_NOTE))) return null;
      if (hasHonestyLabels(versions[versions.length - 1]!.profile)) return null;
      const guide = await reviseGuide(
        tx,
        channelId,
        (content) =>
          content.profile.visual.honestyLabels
            ? null
            : {
                content: { ...content, profile: { ...content.profile, visual: { ...content.profile.visual, honestyLabels: SAY_WHAT_HONESTY_LABELS } } },
                note: `${SAY_WHAT_LABELS_NOTE}: no "A later tale", "Reconstruction" or "Imagined" tag on a story scene; the narration says it, and the storyboard checks the words over each such shot (${LABELS_DECIDED}); a drawn document keeps its "Illustration" label; the earlier versions keep their tags for whatever is pinned to them`,
              },
        SAY_WHAT_SEED_ACTOR,
      );
      const labels = guide?.content.profile.visual.honestyLabels;
      return guide && labels ? { version: guide.version, honestyLabels: labels } : null;
    }, TX);
  } catch (err) {
    if (!(err instanceof ConflictError || err instanceof NotFoundError)) throw err;
    notes.push(`The spoken honesty labels (${SAY_WHAT_LABELS_DECISION.decision}) could not be set: ${err.message}`);
  }
  if (change) {
    notes.push(`Made the channel's honesty labels spoken as guide v${change.version} (${LABELS_DECIDED}: no later-tale, reconstruction or fiction tag on a story scene; the narration says it); its earlier versions are unchanged, so a project pinned to one keeps its tags, and the next sample reads the new version`);
  }
  return { ...seeded, labels: change, notes };
}

// ── Group members drawn before LABEL-1 (KI-455) ─────────────────────────────

/** The drawing defect the seed marks on a group member drawn before LABEL-1 (its next showing draws it again, told this). */
export const SAY_WHAT_MEMBER_REDRAW = 'drawn before its group was given one costume and the check of its brief: draw exactly the brief, its clothes and whether a man or a woman';

/** A group member's key: its group's key and its number ("the-listeners-at-the-market-3", splitGroup). */
const MEMBER_KEY = /-\d+$/;

/** Whether a stored QA record's last check is from before LABEL-1: no brief verdict (offBrief) on its vision check. */
function checkedBeforeLabels(qa: unknown): boolean {
  const attempts = (qa as { attempts?: unknown } | null)?.attempts;
  const last = Array.isArray(attempts) ? (attempts.at(-1) as { vision?: unknown } | undefined) : undefined;
  const vision = last?.vision;
  return !(vision && typeof vision === 'object' && Array.isArray((vision as { offBrief?: unknown }).offBrief));
}

/**
 * The QA record's once-only stamp of this step. It outlives the mark: a redraw that fails its check keeps the old
 * picture and takes the marks off (the library's rule), and the stamp stops the next deploy from marking it again.
 */
const REDRAW_STAMP = 'memberRedrawKI455';

/** A QA record with the redraw mark added (as CastLibrary.markDefect: once, at most eight) and the stamp. */
function withRedrawMark(qa: unknown): Prisma.InputJsonValue {
  const base = (qa && typeof qa === 'object' ? qa : {}) as Record<string, unknown>;
  const marks = Array.isArray(base.lookDefects) ? base.lookDefects.filter((m): m is string => typeof m === 'string' && m.trim().length > 0) : [];
  return json({ ...base, lookDefects: [...new Set([...marks, SAY_WHAT_MEMBER_REDRAW])].slice(0, 8), [REDRAW_STAMP]: true });
}

/** Whether this step has marked the record before (whatever became of the mark). */
const stamped = (qa: unknown): boolean => !!qa && typeof qa === 'object' && (qa as Record<string, unknown>)[REDRAW_STAMP] === true;

/**
 * KI-455 (LABEL-1): the cast library reuses an APPROVED picture by key, so a group member drawn before its group was
 * given one costume and before the cast QA checked the brief (offBrief) keeps its picture: the listener in a bonnet,
 * bodice and skirt with a moustache in the owner's sample. Every APPROVED character of the channel whose key is a
 * member's ("-<n>") and whose last check has no brief verdict is marked with a drawing defect (as markDefect), with its
 * APPROVED poses, so the next render that shows it draws it again from its current brief under the current check; a
 * picture that fails that check leaves the old one in place (shouldPaint, the library's rule). Nothing is drawn here
 * and nothing is spent until a render shows the member. Once per member (a stamp on its QA record that outlives the mark): one marked before, or checked since, is left
 * alone, so every later deploy finds none. Never a failure of the deploy.
 */
async function withRedrawnMembers(db: Database, seeded: SayWhatSeedResult): Promise<SayWhatSeedResult> {
  if (seeded.skipped) return seeded;
  const notes = [...seeded.notes];
  let marked = 0;
  try {
    const members = await db.castCharacter.findMany({ where: { channelId: seeded.channelId, status: 'APPROVED' }, select: { id: true, key: true, qa: true, poses: { where: { status: 'APPROVED' }, select: { id: true, qa: true } } } });
    for (const m of members) {
      if (!MEMBER_KEY.test(m.key) || !checkedBeforeLabels(m.qa) || stamped(m.qa)) continue;
      await db.$transaction([
        db.castCharacter.update({ where: { id: m.id }, data: { qa: withRedrawMark(m.qa) } }),
        ...m.poses.filter((p) => !stamped(p.qa)).map((p) => db.castPose.update({ where: { id: p.id }, data: { qa: withRedrawMark(p.qa) } })),
      ]);
      marked += 1;
    }
  } catch (err) {
    notes.push(`The group members drawn before LABEL-1 could not all be marked to be drawn again (KI-455): ${err instanceof Error ? err.message : String(err)}`);
  }
  if (marked) notes.push(`Marked ${marked} group member${marked === 1 ? '' : 's'} drawn before LABEL-1 (KI-455) to be drawn again from the current brief the next time a render shows ${marked === 1 ? 'it' : 'them'}, with ${marked === 1 ? 'its' : 'their'} poses`);
  return { ...seeded, membersMarked: marked, notes };
}

// ---------------------------------------------------------------------------------------------------------------------
// The caption look (CAPS-1, SW-041): the last step of the chain but the narrator's modes (SW-042), self-contained, so it merges beside the others.

/** What the note of the guide version that gave the channel its caption look starts with: the step's once-only mark. */
export const SAY_WHAT_CAPTIONS_NOTE = `captions ${SAY_WHAT_CAPTIONS_DECISION.decision}`;

/** The one guide version the seed makes for the caption look (SW-041). */
export interface SayWhatCaptionsChange {
  /** The new guide version's number. */
  version: number;
  /** The caption look it carries (SAY_WHAT_CAPTION_LOOK). */
  look: CaptionLook;
}

/** Whether a stored version's profile (as stored, any version's) has a caption look. */
const hasCaptionLook = (profile: unknown): boolean => {
  const look = (profile as { visual?: { captionLook?: unknown } } | null)?.visual?.captionLook;
  return look !== undefined && look !== null;
};

/**
 * Gives a channel this seed made its one caption look (SW-041): ONCE, as one new guide version on top of its newest,
 * when none of its versions has had a look (production's, seeded before CAPS-1); a channel the seed makes from now on
 * has it from its version 1. The earlier versions are never edited: a project pinned to one keeps its captions as they
 * were (the sample's subtitle box; an episode without burned captions). A channel a person made, or whose versions
 * have had a look in any version (given here, or a person's), is left as it is. A newest version the look cannot sit on
 * (brand colours a person changed, a narrator corner that would meet the band) is noted and left as it is.
 */
async function withCaptionLook(db: Database, seeded: SayWhatSeedResult): Promise<SayWhatSeedResult> {
  if (seeded.skipped) return seeded;
  const notes = [...seeded.notes];
  const channelId = seeded.channelId;
  let change: SayWhatCaptionsChange | null = null;
  try {
    change = await db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM channels WHERE id = ${channelId}::uuid FOR UPDATE`;
      const versions = await tx.channelStyleGuide.findMany({ where: { channelId }, orderBy: { version: 'asc' }, select: { version: true, createdBy: true, profile: true, note: true } });
      if (!versions.length) return null;
      if (versions.some((v) => v.note?.startsWith(SAY_WHAT_CAPTIONS_NOTE) || hasCaptionLook(v.profile))) return null;
      if (versions[0]!.createdBy !== SAY_WHAT_SEED_ACTOR) return null;
      const refused: { reason: string | null } = { reason: null };
      const guide = await reviseGuide(
        tx,
        channelId,
        (content) => {
          if (content.profile.visual.captionLook) return null;
          const profile = ChannelProfile.safeParse({ ...content.profile, visual: { ...content.profile.visual, captionLook: sayWhatCaptionLook() } });
          if (!profile.success) {
            refused.reason = profile.error.issues.map((i) => i.message).join('; ');
            return null;
          }
          return {
            content: { ...content, profile: profile.data },
            note: `${SAY_WHAT_CAPTIONS_NOTE}: one caption look (${SAY_WHAT_CAPTIONS_DECISION.date}): Montserrat ExtraBold at 8.6% of the frame's height, white with the spoken word brand yellow, a thick dark outline and a hard shadow, no box, at most two short lines in one fixed band clear of the narrator's corner; the sample and films draw it, and episodes burn it in once over the whole cut; the earlier versions keep their captions for whatever is pinned to them`,
          };
        },
        SAY_WHAT_SEED_ACTOR,
      );
      if (refused.reason) throw new ConflictError(`its newest version cannot take it (${refused.reason})`);
      const look = guide?.content.profile.visual.captionLook;
      return guide && look ? { version: guide.version, look: { ...look, colours: { ...look.colours }, band: { ...look.band } } } : null;
    }, TX);
  } catch (err) {
    if (!(err instanceof ConflictError || err instanceof NotFoundError)) throw err;
    notes.push(`The caption look (${SAY_WHAT_CAPTIONS_DECISION.decision}) could not be set: ${err.message}`);
  }
  if (change) {
    notes.push(
      `Gave the channel its caption look as guide v${change.version} (${SAY_WHAT_CAPTIONS_DECISION.decision}: Montserrat ExtraBold, white with the spoken word yellow, outlined, no box, two short lines in a fixed band); its earlier versions are unchanged, so a project pinned to one keeps its captions as they were, and every render and episode made on it from now on draws the look`,
    );
  }
  return { ...seeded, captions: change, notes };
}

// ── The narrator's modes inside a story (SW-042) ────────────────────────────

/** What the note of the guide version that gave the narrator his modes starts with: the step's once-only mark. */
export const SAY_WHAT_MODES_NOTE = `modes ${SAY_WHAT_NARRATOR_MODES_DECISION.decision}`;

/** The one guide version the seed makes for the narrator's modes (SW-042). */
export interface SayWhatModesChange {
  /** The new guide version's number. */
  version: number;
  /** The modes it carries (SAY_WHAT_NARRATOR_MODES). */
  modes: ChannelNarratorModes;
}

const MODES_DECIDED = `the owner's words of ${SAY_WHAT_NARRATOR_MODES_DECISION.date}, ${SAY_WHAT_NARRATOR_MODES_DECISION.decision}`;

/** The stored profile's narrator (any version's, as stored). */
const storedNarrator = (profile: unknown): { motion?: unknown; modes?: unknown } | null => {
  const n = (profile as { visual?: { narrator?: unknown } } | null)?.visual?.narrator;
  return n && typeof n === 'object' ? (n as { motion?: unknown; modes?: unknown }) : null;
};

/**
 * The narrator's modes' one guide version (SW-042, the owner's pick of NARR-2's option B): a channel the seed made
 * whose newest version has the living narrator (SW-031) without modes, and none of whose versions is the seed's modes
 * version, gets visual.narrator.modes (SAY_WHAT_NARRATOR_MODES), once, as a new version on top of its newest, under
 * the channel's lock: presenter beats, pop-up reactions, peeks and his small actions, the scene behind him still. It
 * runs last, so it is the newest version on every deploy that adds it. Everything else of the newest version is kept.
 * A channel the seed makes from now on has the modes from its version 1 (the canonical profile), and one given the
 * living narrator only now (the scenes step) has them with it: neither gets this version. A channel whose newest
 * narrator has modes (a person's own numbers), is not the living one or is absent (a person took him off), a channel
 * that has had this version (a person may have taken the modes out since), and a channel a person made are left as
 * they are. The earlier versions are never edited: a project or episode pinned to one keeps him in his corner. Never a
 * failure of the deploy.
 */
async function withNarratorModes(db: Database, seeded: SayWhatSeedResult): Promise<SayWhatSeedResult> {
  if (seeded.skipped) return seeded;
  const notes = [...seeded.notes];
  const channelId = seeded.channelId;
  let change: SayWhatModesChange | null = null;
  try {
    change = await db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM channels WHERE id = ${channelId}::uuid FOR UPDATE`;
      const versions = await tx.channelStyleGuide.findMany({ where: { channelId }, orderBy: { version: 'asc' }, select: { version: true, createdBy: true, profile: true, note: true } });
      if (!versions.length) return null;
      if (versions[0]!.createdBy !== SAY_WHAT_SEED_ACTOR) return null;
      // Once: a channel that has had this version is left as it is (a person may have taken the modes out since).
      if (versions.some((v) => v.note?.startsWith(SAY_WHAT_MODES_NOTE))) return null;
      const newest = storedNarrator(versions[versions.length - 1]!.profile);
      if (!newest || newest.motion !== 'living' || (newest.modes !== undefined && newest.modes !== null)) return null;
      const guide = await reviseGuide(
        tx,
        channelId,
        (content) => {
          const narrator = content.profile.visual.narrator;
          if (!narrator || narrator.motion !== 'living' || narrator.modes) return null;
          return {
            content: { ...content, profile: { ...content.profile, visual: { ...content.profile.visual, narrator: { ...narrator, modes: sayWhatNarratorModes() } } } },
            note: `${SAY_WHAT_MODES_NOTE}: the narrator steps out of his corner as the story asks, never by a fade: presenter beats on the set-up, the turns and the payoff, the shot staged right of him; big reactions popping up from the frame's foot; peeks on hedged lines; his own small actions (a look, a point, a lean-in, a hop, a shrug, a bob); the scene behind him still (${MODES_DECIDED}); the earlier versions keep him in his corner for whatever is pinned to them`,
          };
        },
        SAY_WHAT_SEED_ACTOR,
      );
      const modes = guide?.content.profile.visual.narrator?.modes;
      return guide && modes ? { version: guide.version, modes } : null;
    }, TX);
  } catch (err) {
    if (!(err instanceof ConflictError || err instanceof NotFoundError)) throw err;
    notes.push(`The narrator's modes (${SAY_WHAT_NARRATOR_MODES_DECISION.decision}) could not be set: ${err.message}`);
  }
  if (change) {
    const m = change.modes;
    notes.push(
      `Gave the narrator his modes as guide v${change.version} (${MODES_DECIDED}: ${m.presenter.perStory.min} to ${m.presenter.perStory.max} presenter beats a story at ${m.presenter.height} of the frame's height, at most ${m.reaction.maxPerStory} pop-up reactions ${m.reaction.gapMs / 1000} s apart, at most ${m.peek.maxPerStory} peeks and ${m.actions.maxPerStory} small actions; the scene behind him stays still); its earlier versions are unchanged, so a project pinned to one keeps him in his corner`,
    );
  }
  return { ...seeded, modes: change, notes };
}

// ── Moving the work in progress to a version the seed made ───────────────────

/**
 * Moves what is being made with the version a seed step's new version is based on to the new one (the music's, the
 * drawing model's and the finished episode's steps; as MODERN-1's setModernAnchors moves its work): the channel's
 * episodes not yet approved (or turned down) and its projects not yet approved, each project's move a project event
 * (adoptLatestGuide). Approved work keeps its version. Never a failure of the deploy: a move that fails is noted (the
 * project's own "use the newest guide" moves it).
 */
async function moveWorkInProgress(db: Database, channelId: string, made: { version: number; guideId: string; basedOnId: string | null }, notes: string[]): Promise<{ projects: number; episodes: number }> {
  let episodes = 0;
  let projects = 0;
  if (!made.basedOnId) return { projects, episodes };
  const from = made.basedOnId;
  try {
    episodes = (await db.episode.updateMany({ where: { channelId, channelGuideId: from, status: { notIn: ['APPROVED', 'PUBLISHED', 'REJECTED', 'CANCELLED', 'DENIED'] } }, data: { channelGuideId: made.guideId } })).count;
  } catch (err) {
    notes.push(`The episodes in progress could not be moved to guide v${made.version}: ${err instanceof Error ? err.message : String(err)}`);
  }
  const open = await db.project.findMany({ where: { channelId, channelGuideId: from, status: { notIn: ['APPROVED', 'PUBLISHED'] }, archivedAt: null }, select: { id: true, slug: true } });
  for (const p of open) {
    try {
      if ((await adoptLatestGuide(db, p.id, SAY_WHAT_SEED_ACTOR)).changed) projects++;
    } catch (err) {
      notes.push(`Project ${p.slug} could not be moved to guide v${made.version}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  return { projects, episodes };
}

// ── The music (SW-045, MUSIC-2) ─────────────────────────────────────────────

/** What the note of the guide version that gave the channel its music starts with: the step's once-only mark. */
export const SAY_WHAT_MUSIC_NOTE = `music ${SAY_WHAT_MUSIC_DECISION.decision}`;

/** The one guide version the seed makes for the music (SW-045), and the work in progress it moved to it. */
export interface SayWhatMusicChange {
  /** The new guide version's number. */
  version: number;
  /** The music it carries (SAY_WHAT_MUSIC). */
  music: MusicToneProfile;
  /** Projects not yet approved moved to it from the version before (each move a project event). */
  projects: number;
  /** Episodes not yet approved moved to it from the version before. */
  episodes: number;
}

const MUSIC_DECIDED = `the owner's words of ${SAY_WHAT_MUSIC_DECISION.date}, ${SAY_WHAT_MUSIC_DECISION.decision}`;

/** The stored music of a version (as stored), whether it holds a track per section. */
const holdsPerSection = (musicTone: unknown): boolean => (musicTone as { holdPerSection?: unknown } | null)?.holdPerSection === true;

/**
 * The music's one guide version (SW-045, MUSIC-2): a channel the seed made, none of whose versions is the seed's
 * music version and whose newest does not hold a track per section, gets SAY_WHAT_MUSIC (the whole Emporium, its
 * originals included; under the whole story; one track held through each section; its levels as heard) as
 * its music, once, as a new version on top of its newest, under the channel's lock; everything else of the newest is
 * kept. It runs last, so it is the newest version on the deploy that adds it. What is being made with the version
 * before it then moves to it, as MODERN-1 moved its work (projects and episodes not yet approved; each project's move
 * a project event naming the seed): the pilot's story 1 is rendered again with the new music. A channel the seed makes
 * from now on has the music from its version 1 and gets no version here. A channel a person made, one that has had
 * this version (a person may have changed the music since) and one whose newest music a person set to hold per
 * section are left as they are. The earlier versions are never edited. Never a failure of the deploy: a move that
 * fails is noted (the project's own "use the newest guide" moves it).
 */
async function withMusic(db: Database, seeded: SayWhatSeedResult): Promise<SayWhatSeedResult> {
  if (seeded.skipped) return seeded;
  const notes = [...seeded.notes];
  const channelId = seeded.channelId;
  let made: { version: number; guideId: string; basedOnId: string | null; music: MusicToneProfile } | null = null;
  try {
    made = await db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM channels WHERE id = ${channelId}::uuid FOR UPDATE`;
      const versions = await tx.channelStyleGuide.findMany({ where: { channelId }, orderBy: { version: 'asc' }, select: { version: true, createdBy: true, note: true, musicTone: true } });
      if (!versions.length) return null;
      if (versions[0]!.createdBy !== SAY_WHAT_SEED_ACTOR) return null;
      // Once: a channel that has had this version is left as it is (a person may have changed the music since).
      if (versions.some((v) => v.note?.startsWith(SAY_WHAT_MUSIC_NOTE))) return null;
      if (holdsPerSection(versions[versions.length - 1]!.musicTone)) return null;
      const music = sayWhatMusic();
      const guide = await reviseGuide(
        tx,
        channelId,
        (content) => {
          if (content.musicTone.holdPerSection) return null;
          return {
            content: { ...content, musicTone: music },
            note: `${SAY_WHAT_MUSIC_NOTE}: Lud and Schlatt's Musical Emporium in full, its originals with its classical pieces, under the whole story, one track held through each section of it and changing only where the section does, as heard, never closer than ${music.underSpeechDbBelowVoice} dB under the voice while he talks and ${music.betweenSpeechDbBelowVoice} dB in his pauses, with no duck under his words (${MUSIC_DECIDED}); the earlier versions keep their music for whatever is pinned to them`,
          };
        },
        SAY_WHAT_SEED_ACTOR,
      );
      if (!guide) return null;
      const row = await tx.channelStyleGuide.findUniqueOrThrow({ where: { id: guide.guideId }, select: { basedOnId: true } });
      return { version: guide.version, guideId: guide.guideId, basedOnId: row.basedOnId, music: guide.content.musicTone };
    }, TX);
  } catch (err) {
    if (!(err instanceof ConflictError || err instanceof NotFoundError)) throw err;
    notes.push(`The music (${SAY_WHAT_MUSIC_DECISION.decision}) could not be set: ${err.message}`);
  }
  if (!made) return { ...seeded, music: null, notes };
  // What is being made with the version before it moves to it (as MODERN-1's setModernAnchors moves its work).
  const { projects, episodes } = await moveWorkInProgress(db, channelId, made, notes);
  const m = made.music;
  notes.push(
    `Gave the channel its music as guide v${made.version} (${MUSIC_DECIDED}: Lud and Schlatt's Musical Emporium in full, under the whole story, one track held through each section, as heard, never closer than ${m.underSpeechDbBelowVoice} dB under the voice while he talks); ${projects} project(s) and ${episodes} episode(s) in progress moved to it; its earlier versions are unchanged, so anything else pinned to one keeps its music`,
  );
  return { ...seeded, music: { version: made.version, music: m, projects, episodes }, notes };
}

// ── The drawing model and the look's pass mark (SW-050, MODEL-2) ────────────

/** What the note of the guide version that gave the channel its drawing model starts with: the step's once-only mark. */
export const SAY_WHAT_MODEL_NOTE = `drawing model ${SAY_WHAT_MODEL_DECISION.decision}`;

/** The one guide version the seed makes for the drawing model and the look's pass mark (SW-050), and the work in progress it moved to it. */
export interface SayWhatModelChange {
  /** The new guide version's number. */
  version: number;
  /** The image model it names (SAY_WHAT_MODEL_DECISION.imageModel). */
  imageModel: string;
  /** Its look bar (a person's higher one is kept). */
  lookThreshold: number;
  /** Projects not yet approved moved to it from the version before (each move a project event). */
  projects: number;
  /** Episodes not yet approved moved to it from the version before. */
  episodes: number;
}

const MODEL_DECIDED = `the owner's words of ${SAY_WHAT_MODEL_DECISION.date}, ${SAY_WHAT_MODEL_DECISION.decision}`;

/**
 * The drawing model's one guide version (SW-050, MODEL-2): a channel the seed made, none of whose versions is the
 * seed's model version and whose newest names no image model of a person's, gets SAY_WHAT_MODEL_DECISION's image
 * model and its look bar (a higher bar a person set is kept), once, as a new version on top of its newest, under the
 * channel's lock; everything else of the newest is kept. It runs last, so it is the newest version on the deploy that
 * adds it. What is being made with the version before it then moves to it, as the music's step moved its work: the
 * pilot's stories are drawn with the new model. A channel the seed makes from now on has the model and the bar from
 * its version 1 (SAY_WHAT_PROFILE) and gets no version here. The library's pictures are not touched here: an approved picture
 * drawn with another model is drawn again the first time a render asks for it (CastLibrary.owesModel). A channel a
 * person made, one that has had this version (a person may have changed the model since) and one whose newest names
 * an image model (a person's choice) are left as they are. The earlier versions are never edited. Never a failure of
 * the deploy: a move that fails is noted (the project's own "use the newest guide" moves it).
 */
async function withDrawingModel(db: Database, seeded: SayWhatSeedResult): Promise<SayWhatSeedResult> {
  if (seeded.skipped) return seeded;
  const notes = [...seeded.notes];
  const channelId = seeded.channelId;
  const { imageModel, lookThreshold } = SAY_WHAT_MODEL_DECISION;
  let made: { version: number; guideId: string; basedOnId: string | null; lookThreshold: number } | null = null;
  try {
    made = await db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM channels WHERE id = ${channelId}::uuid FOR UPDATE`;
      const versions = await tx.channelStyleGuide.findMany({ where: { channelId }, orderBy: { version: 'asc' }, select: { version: true, createdBy: true, note: true } });
      if (!versions.length) return null;
      if (versions[0]!.createdBy !== SAY_WHAT_SEED_ACTOR) return null;
      // Once: a channel that has had this version is left as it is (a person may have changed the model since).
      if (versions.some((v) => v.note?.startsWith(SAY_WHAT_MODEL_NOTE))) return null;
      const guide = await reviseGuide(
        tx,
        channelId,
        (content) => {
          const production = content.profile.production;
          // An image model already named is a person's choice: left as it is.
          if (production.imageModel !== null) return null;
          const bar = production.lookThreshold !== null && production.lookThreshold > lookThreshold ? production.lookThreshold : lookThreshold;
          return {
            content: { ...content, profile: ChannelProfile.parse({ ...content.profile, production: { ...production, imageModel, lookThreshold: bar } }) },
            note: `${SAY_WHAT_MODEL_NOTE}: people, poses, props and places drawn with Seedream 5.5 (${imageModel}), which passed all ten of story 1's pictures in the drawing model comparison, and a scene whose lowest look score is under ${bar} of 10 staged again (${MODEL_DECIDED}); a picture drawn with the earlier model is drawn again the first time a render asks for it; the earlier versions keep their model for whatever is pinned to them`,
          };
        },
        SAY_WHAT_SEED_ACTOR,
      );
      if (!guide) return null;
      const row = await tx.channelStyleGuide.findUniqueOrThrow({ where: { id: guide.guideId }, select: { basedOnId: true } });
      return { version: guide.version, guideId: guide.guideId, basedOnId: row.basedOnId, lookThreshold: guide.content.profile.production.lookThreshold ?? lookThreshold };
    }, TX);
  } catch (err) {
    if (!(err instanceof ConflictError || err instanceof NotFoundError)) throw err;
    notes.push(`The drawing model (${SAY_WHAT_MODEL_DECISION.decision}) could not be set: ${err.message}`);
  }
  if (!made) return { ...seeded, drawingModel: null, notes };
  // What is being made with the version before it moves to it (as the music's step moves its work).
  const { projects, episodes } = await moveWorkInProgress(db, channelId, made, notes);
  notes.push(
    `Gave the channel its drawing model as guide v${made.version} (${MODEL_DECIDED}: Seedream 5.5, and the look's pass mark ${made.lookThreshold} of 10); ${projects} project(s) and ${episodes} episode(s) in progress moved to it; its earlier versions are unchanged, so anything else pinned to one keeps its model`,
  );
  return { ...seeded, drawingModel: { version: made.version, imageModel, lookThreshold: made.lookThreshold, projects, episodes }, notes };
}

// ── The finished episode: the 2160p master and the one ask to subscribe (SW-055) ──

/** What the note of the guide version that gave the channel its finished episode starts with: the step's once-only mark. */
export const SAY_WHAT_FINISH_NOTE = `finished episode ${SAY_WHAT_FINISH_DECISION.decision}`;

/** The one guide version the seed makes for the finished episode (SW-055), and the work in progress it moved to it. */
export interface SayWhatFinishChange {
  /** The new guide version's number. */
  version: number;
  /** When its episodes ask the viewer to subscribe (SAY_WHAT_FINISH_DECISION's, or a person's own kept). */
  subscribeAsk: SubscribeAsk;
  /** Its episodes' master picture (SAY_WHAT_FINISH_DECISION's, or a person's own kept). */
  resolution: MasterResolution;
  /** Projects not yet approved moved to it from the version before (each move a project event). */
  projects: number;
  /** Episodes not yet approved moved to it from the version before. */
  episodes: number;
}

const FINISH_DECIDED = `the owner's words of ${SAY_WHAT_FINISH_DECISION.date}, ${SAY_WHAT_FINISH_DECISION.decision}`;

/**
 * The finished episode's one guide version (SW-055): a channel the seed made, none of whose versions is the seed's
 * finish version and whose newest leaves either setting unset, gets SAY_WHAT_FINISH_DECISION's ask to subscribe (once,
 * straight after the first story) and its 2160p master, once, as a new version on top of its newest, under the
 * channel's lock; a setting a person gave the newest is kept, and everything else of it is kept. It runs last, so it is
 * the newest version on the deploy that adds it. What is being made with the version before it then moves to it, as
 * the drawing model's step moved its work: the pilot's presenter lines carry the ask and its master is made in 2160p.
 * A channel the seed makes from now on has both from its version 1 (SAY_WHAT_PROFILE) and gets no version here. A
 * channel a person made, one that has had this version (a person may have changed either setting since) and one whose
 * newest has both settings are left as they are. The earlier versions are never edited. Never a failure of the
 * deploy: a move that fails is noted.
 */
async function withFinish(db: Database, seeded: SayWhatSeedResult): Promise<SayWhatSeedResult> {
  if (seeded.skipped) return seeded;
  const notes = [...seeded.notes];
  const channelId = seeded.channelId;
  let made: { version: number; guideId: string; basedOnId: string | null; subscribeAsk: SubscribeAsk; resolution: MasterResolution } | null = null;
  try {
    made = await db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM channels WHERE id = ${channelId}::uuid FOR UPDATE`;
      const versions = await tx.channelStyleGuide.findMany({ where: { channelId }, orderBy: { version: 'asc' }, select: { version: true, createdBy: true, note: true } });
      if (!versions.length) return null;
      if (versions[0]!.createdBy !== SAY_WHAT_SEED_ACTOR) return null;
      // Once: a channel that has had this version is left as it is (a person may have changed either setting since).
      if (versions.some((v) => v.note?.startsWith(SAY_WHAT_FINISH_NOTE))) return null;
      const guide = await reviseGuide(
        tx,
        channelId,
        (content) => {
          const publishing = content.profile.publishing;
          // Both settings already there (a person's, or a channel made with them): nothing to give.
          if (publishing.subscribeAsk !== undefined && publishing.resolution !== undefined) return null;
          // A setting a person gave is kept as it is.
          const subscribeAsk = publishing.subscribeAsk ?? SAY_WHAT_FINISH_DECISION.subscribeAsk;
          const resolution = publishing.resolution ?? SAY_WHAT_FINISH_DECISION.resolution;
          const ask = subscribeAsk === 'after-first-story' ? 'the presenter asks the viewer to subscribe once, in his own words, at the start of the first transition, straight after the first story' : `the ask to subscribe ${subscribeAsk}`;
          const picture = resolution === '2160p' ? "each episode's master is made at 3840×2160 (2160p), its captions drawn at that size" : `each episode's master is made at ${resolution}`;
          return {
            content: { ...content, profile: ChannelProfile.parse({ ...content.profile, publishing: { ...publishing, subscribeAsk, resolution } }) },
            note: `${SAY_WHAT_FINISH_NOTE}: ${picture}, and ${ask} (${FINISH_DECIDED}); the earlier versions keep the 1080p master and no ask for whatever is pinned to them`,
          };
        },
        SAY_WHAT_SEED_ACTOR,
      );
      if (!guide) return null;
      const row = await tx.channelStyleGuide.findUniqueOrThrow({ where: { id: guide.guideId }, select: { basedOnId: true } });
      const p = guide.content.profile.publishing;
      return { version: guide.version, guideId: guide.guideId, basedOnId: row.basedOnId, subscribeAsk: p.subscribeAsk ?? SAY_WHAT_FINISH_DECISION.subscribeAsk, resolution: p.resolution ?? SAY_WHAT_FINISH_DECISION.resolution };
    }, TX);
  } catch (err) {
    if (!(err instanceof ConflictError || err instanceof NotFoundError)) throw err;
    notes.push(`The finished episode (${SAY_WHAT_FINISH_DECISION.decision}) could not be set: ${err.message}`);
  }
  if (!made) return { ...seeded, finish: null, notes };
  // What is being made with the version before it moves to it (as the drawing model's step moves its work).
  const { projects, episodes } = await moveWorkInProgress(db, channelId, made, notes);
  notes.push(
    `Gave the channel its finished episode as guide v${made.version} (${FINISH_DECIDED}: a ${made.resolution} master, and one ask to subscribe ${made.subscribeAsk === 'after-first-story' ? 'straight after the first story' : made.subscribeAsk}); ${projects} project(s) and ${episodes} episode(s) in progress moved to it; its earlier versions are unchanged, so anything else pinned to one keeps its 1080p master and no ask`,
  );
  return { ...seeded, finish: { version: made.version, subscribeAsk: made.subscribeAsk, resolution: made.resolution, projects, episodes }, notes };
}
