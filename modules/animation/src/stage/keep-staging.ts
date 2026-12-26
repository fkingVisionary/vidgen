import { createHash } from 'node:crypto';
import { z } from 'zod';
import { LOOK_BROKEN_MAX, type ChannelStyleGuideContent } from '@docengine/core';
import type { StorageProvider } from '@docengine/providers';
import { sfxOf } from '../sfx/prompt.ts';
import { stagingRules } from '../visual-policy.ts';
import { keptBytes } from './keep.ts';
import { PAIR, unseenOf } from './plan.ts';
import { choreographyPrompt, choreographySystemPrompt, shotBrief, toldAsNew } from './prompts.ts';
import { NewPoseOutput } from './schemas.ts';
import type { ChoreographyOutput, SceneOutput } from './schemas.ts';
import { popFreeSchema } from './staging.ts';
import { ownScene } from './story-keys.ts';
import type { CastIndex, CastPlan, CastPlanCharacter, ShotInput, StageWord, StoryKeys, SubjectInput } from './types.ts';

/**
 * STAGEKEEP-1 (KI-896): a story's staging is kept between its renders. Every render of a story asked the choreographer
 * about every shot again, though most of what it is told of a shot is the same from one render to the next: story 1's
 * tenth render paid for 107 scenes it already had a settled answer for. Here: what a finished render settled on for
 * each shot (the choreographer's own answer, nothing a rule of code made of it) is kept with what the choreographer was
 * told when it gave it, and the next render of the story takes each answer that would be asked for with the very same
 * words and still names only people, things and places the plan has as they were. A shot told anything else is staged
 * afresh, as before.
 *
 * Only the answer is kept. The planner, every repair and every check run again on a kept scene as on a new one, so a
 * rule made after the answer was given still holds for it, and a scene that breaks one is staged again as any is.
 *
 * Kept per story, in the storage as the kept cast is (keep.ts): the render's report and the library are not touched,
 * and there is no table for it. A file that is no kept staging keeps nothing and one that cannot be written is said,
 * and neither stops or changes a render. Only a storage that does not answer a read is thrown (KI-970): it has not
 * said whether anything is kept.
 */

/**
 * The kept staging's format: a file of another version is not read. Version 2 (KI-896): a take notes what the
 * choreographer was told when it was decided, a thing is keyed by its size as the choreographer is told it (a whole
 * percent), a scene staged again is kept with no director's read, and a shot the render itself flagged is not kept. A
 * file of version 1 was kept by none of these rules: it is said as one of an older format (KEPT_OLDER), never taken.
 */
export const STAGE_KEEP_VERSION = 2;

/** Where a story's kept staging is stored: the one its next render reads. */
export const keptStagingKey = (projectId: string) => `animation/keep/${projectId}/staging.json`;
/** A finished render's own copy of it (ANIMATION_KEEP_STAGING_FROM names one to take on purpose). */
export const keptStagingOfRenderKey = (projectId: string, renderId: string) => `animation/keep/${projectId}/staging/${renderId}.json`;

/** The three settings of ANIMATION_KEEP_STAGING. */
export const KEEP_STAGING_MODES = ['off', 'report', 'on'] as const;
export type KeepStagingMode = (typeof KEEP_STAGING_MODES)[number];
/** The setting of a render stage that is given none (the API gives its variable's, whose default is the same). */
export const KEEP_STAGING_DEFAULT: KeepStagingMode = 'report';

/**
 * A small plan of one person, one thing and one place, for the basis: the choreographer's call is worded once with it
 * and no shot, so a change to how a call words its frame or its cast list is a change of the basis.
 */
export const BASIS_PLAN: CastPlan = {
  source: 'ai',
  period: '',
  characters: [{ key: 'a-person', name: 'A person', subjectKey: null, basis: 'GENERIC', reuse: false, description: 'a person', costume: 'a coat', features: 'short hair', role: 'a person', genericFigure: null, group: null }],
  props: [{ key: 'a-thing', name: 'A thing', description: 'a thing', reuse: false, sizeVsPerson: 0.2 }],
  sets: [{ key: 'a-place', name: 'A place', description: 'a place', reuse: false, shots: [] }],
  notes: [],
};

const sha = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const short = (value: unknown) => sha(value).slice(0, 16);

const Extra = z
  .object({
    key: z.string().min(1),
    name: z.string(),
    subjectKey: z.string().nullable(),
    alsoPlays: z.array(z.string()).optional(),
    basis: z.string(),
    reuse: z.boolean(),
    description: z.string(),
    costume: z.string(),
    features: z.string(),
    role: z.string(),
    genericFigure: z.string().nullable(),
    group: z.string().nullable(),
  })
  .passthrough();

/** The director's read of a kept scene (DIRECT-REVIEW), so a scene it has read is not read again. */
export const KeptDirectorRead = z.object({ version: z.string(), score: z.number(), issues: z.array(z.string()), sentBack: z.boolean() });
export type KeptDirectorRead = z.infer<typeof KeptDirectorRead>;

/**
 * What a kept scene names of the plan, each with the plan entry as it was (planEntryId), and the poses the library held
 * for it.
 */
export const KeptUses = z.object({
  characters: z.record(z.string(), z.string()),
  props: z.record(z.string(), z.string()),
  set: z.object({ key: z.string(), id: z.string() }).nullable(),
  /** The people the choreographer added to the plan that the scene stages (carried with the file, by key). */
  extras: z.array(z.string()),
  /**
   * "person/pose": the poses it uses that the library held when it was staged (one gone since is not asked for again).
   */
  poses: z.array(z.string()),
});
export type KeptUses = z.infer<typeof KeptUses>;

/** What a kept scene showed once planned: the net (F13) stages a taken shot afresh where today's plan shows less. */
export const KeptShown = z.object({ people: z.number().int().min(0), props: z.number().int().min(0), set: z.boolean() });
export type KeptShown = z.infer<typeof KeptShown>;

export const KeptShot = z.object({
  /** shotKeyOf: what the choreographer was told of the shot. */
  key: z.string(),
  /**
   * The choreographer's scene as answered, the story's own keys and the art director's set key in it (parsed when
   * taken).
   */
  scene: z.unknown(),
  uses: KeptUses,
  /** The poses its answer asked for that the scene uses: asked for again with it. */
  poses: z.array(NewPoseOutput),
  shown: KeptShown,
  /** The render whose model call staged it, and in which round of it. */
  from: z.string(),
  round: z.string(),
  /** The director's read of this very scene; null for one nobody read, and for one staged again after its read. */
  director: KeptDirectorRead.nullable(),
  /**
   * The staging rules it still broke at the end of that render. KI-896: such a shot is no longer kept (flaggedWhy), so
   * a render writes none; a record that names one is never taken (takeKept).
   */
  left: z.array(z.string()),
});
export type KeptShot = z.infer<typeof KeptShot>;

export const StagingBasis = z.object({ key: z.string(), parts: z.record(z.string(), z.string()) });
export type StagingBasis = z.infer<typeof StagingBasis>;

export const KeptStaging = z.object({
  version: z.literal(STAGE_KEEP_VERSION),
  projectId: z.string(),
  renderId: z.string(),
  storyboardVersion: z.number().int(),
  guide: z.object({ id: z.string(), version: z.number().int() }),
  basis: StagingBasis,
  extras: z.array(Extra),
  shots: z.record(z.string(), KeptShot),
  savedAt: z.string(),
});
export type KeptStaging = z.infer<typeof KeptStaging>;

/**
 * What a render takes of the kept staging, decided once and saved with the job's progress (the 'take' step): a Retry or
 * a restart carries on with the same take, whatever the file or the switch say by then. `taken`: the shots staged by
 * their kept answer; `reserve`: the kept answers of the shots sent back with a note, put back where the note cannot be
 * staged (F8); `fresh`: each shot staged again and why. In 'report' mode the records are left out (nothing is taken):
 * `wouldKeep` counts them. Every field added later must be optional or defaulted: a saved take that no longer parses
 * is asked again, and every step the job saved after it is dropped and paid again.
 */
export const KeptTake = z.object({
  mode: z.enum(['report', 'on']),
  from: z.string().nullable(),
  of: z.number().int().min(0),
  wouldKeep: z.number().int().min(0),
  why: z.array(z.string()),
  fresh: z.array(z.object({ shotKey: z.string(), why: z.string() })),
  extras: z.array(Extra),
  taken: z.record(z.string(), KeptShot),
  reserve: z.record(z.string(), KeptShot),
  /**
   * KI-896: what the choreographer was told when the take was decided: the basis (its key) and each staged shot's key
   * (shotKeyOf). A job carried on reuses the answers its earlier attempt saved, so the write at the end holds what
   * today's attempt is told against these (keptWriteStop). Absent: a take saved before they were noted, or a take of
   * nothing that was never decided (emptyTake).
   */
  basis: z.string().optional(),
  ids: z.record(z.string(), z.string()).optional(),
});
export type KeptTake = z.infer<typeof KeptTake>;

/** A take of nothing, with the one reason. */
export function emptyTake(mode: 'report' | 'on', of: number, why: string): KeptTake {
  return { mode, from: null, of, wouldKeep: 0, why: [why], fresh: [], extras: [], taken: {}, reserve: {} };
}

/**
 * What reading a kept staging gave: the file; none and no problem (nothing is kept there yet); or none and why the
 * file that is there could not be used (it is not a kept staging this version reads). A storage that does not answer
 * is none of these: the read throws (KI-970).
 */
export interface KeptRead {
  file: KeptStaging | null;
  problem: string | null;
  /**
   * KI-896: the problem is the file's format alone: it was kept by an older version of the kept staging (a lower
   * `version`). Nothing failed, and the render that finds it replaces it with its own.
   */
  older?: true;
}

/** The reason a render gives where the story's kept staging is there and could not be read (never 'none yet'). */
export const KEPT_UNREADABLE = 'the kept staging could not be read: all staged';
/** The reason it gives where the file there was kept by an older version of the kept staging (KI-896). */
export const KEPT_OLDER = 'the kept staging is of an older format: all staged';

async function read(storage: Pick<StorageProvider, 'get' | 'head'>, key: string, projectId: string): Promise<KeptRead> {
  const bytes = await keptBytes(storage, key);
  if (!bytes) return { file: null, problem: null };
  try {
    const raw: unknown = JSON.parse(Buffer.from(bytes).toString('utf8'));
    const parsed = KeptStaging.safeParse(raw);
    if (!parsed.success) {
      // KI-896: a file of a lower version is one this build's earlier versions kept: said as an older format, with
      // the two versions, where it was said as a file that is no kept staging at all.
      const version = raw !== null && typeof raw === 'object' ? (raw as { version?: unknown }).version : undefined;
      if (typeof version === 'number' && version < STAGE_KEEP_VERSION) return { file: null, problem: `the file is of an older format (version ${version}; this version keeps and reads version ${STAGE_KEEP_VERSION})`, older: true };
      return { file: null, problem: 'the file is not a kept staging this version reads' };
    }
    if (parsed.data.projectId !== projectId) return { file: null, problem: "the file is another story's" };
    return { file: parsed.data, problem: null };
  } catch {
    // Said without a word of the file's own text.
    return { file: null, problem: 'the file is cut off or is not JSON' };
  }
}

/**
 * The story's kept staging as it was read: the file, none yet, or why the one there could not be used. Throws where
 * the storage does not answer.
 */
export const readKeptStaging = (storage: Pick<StorageProvider, 'get' | 'head'>, projectId: string): Promise<KeptRead> => read(storage, keptStagingKey(projectId), projectId);

/**
 * The story's kept staging (tests; a render reads it through readKeptStaging); null: none, another version's, another
 * story's, or one that is cut off.
 */
export const loadKeptStaging = async (storage: Pick<StorageProvider, 'get' | 'head'>, projectId: string): Promise<KeptStaging | null> => (await read(storage, keptStagingKey(projectId), projectId)).file;

/**
 * A named render's copy as it was read (ANIMATION_KEEP_STAGING_FROM): the file; none there, or not that render's (no
 * problem); or why the copy there could not be used.
 */
export async function readKeptStagingOfRender(storage: Pick<StorageProvider, 'get' | 'head'>, projectId: string, renderId: string): Promise<KeptRead> {
  const got = await read(storage, keptStagingOfRenderKey(projectId, renderId), projectId);
  return got.file && got.file.renderId !== renderId ? { file: null, problem: null } : got;
}

/** A named render's copy of it (tests); null as above, or where the copy is not that render's. */
export const loadKeptStagingOfRender = async (storage: Pick<StorageProvider, 'get' | 'head'>, projectId: string, renderId: string): Promise<KeptStaging | null> => (await readKeptStagingOfRender(storage, projectId, renderId)).file;

/**
 * Keeps a story's staging: the render's own copy, then the one the story's next render reads. Each is asked of the
 * storage once: it sends a write that fails in passing again by itself (KI-970), and three asks on top of that would
 * hold a finished render for up to 18 minutes at a storage that never answers. True only where the story's file was
 * written; never throws (a render is not failed for it).
 */
export async function saveKeptStaging(storage: Pick<StorageProvider, 'put'>, kept: KeptStaging): Promise<boolean> {
  const body = JSON.stringify(kept);
  const put = async (key: string): Promise<boolean> => {
    try {
      await storage.put(key, body, { contentType: 'application/json', metadata: { render: kept.renderId } });
      return true;
    } catch {
      return false;
    }
  };
  await put(keptStagingOfRenderKey(kept.projectId, kept.renderId));
  return put(keptStagingKey(kept.projectId));
}

/**
 * What every choreographer call of a render is told apart from its shots (decision 3: the content, never the guide's
 * version number): `parts` in clear, so a basis that differs can name what changed. The job gives the parts: the
 * prompt versions that reach the choreographer, the system prompt's and the call frame's hashes, the title, the pacing,
 * the answer's shape, the plan's period, the provider, the model and the effort.
 */
export function stagingBasis(parts: Readonly<Record<string, string>>): StagingBasis {
  const all: Record<string, string> = { keep: String(STAGE_KEEP_VERSION), ...parts };
  return { key: sha(Object.keys(all).sort().map((k) => [k, all[k]])), parts: all };
}

/** The parts of two bases that differ, by name (empty: the same basis). */
export function basisChanges(then: StagingBasis, now: StagingBasis): string[] {
  if (then.key === now.key) return [];
  const names = [...new Set([...Object.keys(then.parts), ...Object.keys(now.parts)])].sort();
  const changed = names.filter((k) => then.parts[k] !== now.parts[k]);
  return changed.length ? changed : ['basis'];
}

/** A hash of a text or value, for a basis part. */
export const basisPart = (value: unknown): string => short(value);

/**
 * What the choreographer is told of one shot: the shot's own brief as the prompt words it (its words on the clock, its
 * subjects, its treatment) and the art director's sets the plan stages it in. The same key: the same question.
 */
export function shotKeyOf(brief: string, sets: readonly string[]): string {
  return sha([brief, [...sets].sort()]);
}

/**
 * What a render's choreographer is told, as the take keys it (decision 3: by its content). `basis`: what every call is
 * told apart from its shots: the prompt versions that reach the choreographer, the system prompt, a call worded with no
 * shot and a fixed small plan (its frame: the title, the pacing, how the cast is listed), the answer's shape, the
 * plan's period, and the model with its settings. `ids`: what it is told of each staged shot (shotKeyOf): its brief as
 * a call words it, and the art director's sets for it. One function for the render and its tests, so what a test holds
 * against the prompt is what a render keys by. `sound`, `popsOff`: the answer's shape, as the take reads a kept scene.
 */
export function stagingTold(a: {
  guide: ChannelStyleGuideContent;
  title: string;
  /** The art director's plan. */
  plan: CastPlan;
  /** The staged shots. */
  shots: readonly ShotInput[];
  words: readonly StageWord[];
  subjects: readonly SubjectInput[];
  /** The prompt versions that reach the choreographer in this render. */
  versions: readonly string[];
  provider: string;
  model: string;
  effort: string;
  maxTokens: number;
  /** A new story (KI-982): its choreographer is told more, so its scenes are kept under those words. Absent: no. */
  newStory?: boolean;
}): { basis: StagingBasis; ids: Map<string, string>; sound: boolean; popsOff: boolean } {
  const popsOff = popFreeSchema(a.guide) !== null;
  const sound = sfxOf(a.guide.profile) !== null;
  const frame = choreographyPrompt({ title: a.title, section: 'S', shots: [], words: [], subjects: [], cast: { characters: [], props: [], sets: [] }, guide: a.guide, plan: { ...BASIS_PLAN, period: a.plan.period }, ...(a.newStory ? { newStory: true } : {}) });
  const basis = stagingBasis({
    versions: a.versions.join('+'),
    system: basisPart(choreographySystemPrompt(a.guide, a.newStory)),
    frame: basisPart(frame),
    title: a.title,
    period: a.plan.period,
    sound: sound ? 'on' : 'off',
    pops: popsOff ? 'off' : 'on',
    provider: a.provider,
    model: a.model,
    effort: a.effort,
    maxTokens: String(a.maxTokens),
  });
  const subjects = new Map(a.subjects.map((s) => [s.key, s]));
  const people = stagingRules(a.guide.profile)?.people ?? false;
  const unseen = unseenOf(a.plan).subjects;
  // As choreographyPrompt words it: a channel without staging rules tells a new story what it tells any other.
  const told = toldAsNew(a.guide, a.newStory);
  const setsOf = (key: string) => a.plan.sets.filter((x) => x.shots.includes(key)).map((x) => x.key);
  const ids = new Map(a.shots.map((s) => [s.key, shotKeyOf(shotBrief(s, a.words, subjects, people, unseen, told), setsOf(s.key))] as const));
  return { basis, ids, sound, popsOff };
}

type PlanCharacter = Pick<CastPlanCharacter, 'key' | 'name' | 'subjectKey' | 'basis' | 'description' | 'costume' | 'features' | 'role' | 'genericFigure' | 'group'>;
type PlanProp = CastPlan['props'][number];
type PlanSet = CastPlan['sets'][number];

/**
 * A plan entry as a kept scene used it (F12): "what it is" and "its words", apart. What it is: a person's key, subject,
 * basis, group and figure; a thing's key and size; a place's key and the change it shows. The words (name, description,
 * costume, features, role) count only for an entry the library holds no drawing of: a drawing in the library is what
 * the viewer sees whatever the words say now (sameEntry). Who else a person plays is left out: it changes which shots
 * they may be staged in, which the planner checks on every scene, kept or new. A thing's size is the whole percent of a
 * person's height the choreographer is told (KI-896: the art director's own fraction was keyed, so a thing it sized
 * 0.334 where it had said 0.33 was another thing, though the choreographer is told 33% both times).
 */
export function planEntryId(kind: 'character', entry: PlanCharacter): string;
export function planEntryId(kind: 'prop', entry: PlanProp): string;
export function planEntryId(kind: 'set', entry: PlanSet): string;
export function planEntryId(kind: 'character' | 'prop' | 'set', entry: PlanCharacter | PlanProp | PlanSet): string {
  if (kind === 'character') {
    const c = entry as PlanCharacter;
    return `${short([c.key, c.subjectKey, c.basis, c.group, c.genericFigure])}.${short([c.name, c.description, c.costume, c.features, c.role])}`;
  }
  if (kind === 'prop') {
    const p = entry as PlanProp;
    return `${short([p.key, Math.round(p.sizeVsPerson * 100), p.large ?? false])}.${short([p.name, p.description])}`;
  }
  const s = entry as PlanSet;
  return `${short([s.key, s.after ? [s.after.of, s.after.change] : null])}.${short([s.name, s.description])}`;
}

/**
 * Whether a plan entry is the one a kept scene used; `held`: the library holds its drawing (its words then do not
 * count).
 */
export function sameEntry(then: string, now: string, held: boolean): boolean {
  const [what, words] = then.split('.');
  const [whatNow, wordsNow] = now.split('.');
  return what === whatNow && (held || words === wordsNow);
}

type SceneRefs = Pick<SceneOutput, 'set' | 'actors' | 'props'>;

/**
 * The people a scene's actor key stands for: the person, or every member of the group it names (a pair's first too).
 */
function peopleOf(key: string, plan: Pick<CastPlan, 'characters'>, extras: readonly Pick<CastPlanCharacter, 'key' | 'group'>[]): { planned: CastPlanCharacter[]; extras: string[] } | null {
  const own = plan.characters.find((c) => c.key === key);
  if (own) return { planned: [own], extras: [] };
  if (extras.some((e) => e.key === key)) return { planned: [], extras: [key] };
  const members = plan.characters.filter((c) => c.group === key);
  const added = extras.filter((e) => e.group === key).map((e) => e.key);
  const first = key.startsWith(PAIR) ? plan.characters.find((c) => c.key === key.slice(PAIR.length)) : undefined;
  if (!members.length && !added.length) return null;
  return { planned: [...(first && !members.includes(first) ? [first] : []), ...members], extras: added };
}

/**
 * The entry of a person or a thing a scene names that the plan does not list and the library holds a drawing of (a
 * clerk an earlier render added and drew: every later render stages them by key, as a drawing of the story's). It is
 * that drawing for as long as the library holds it and the plan does not take the key for an entry of its own.
 */
export const HELD_ENTRY = 'library';

/**
 * What a scene names of the plan, with each entry as it is (F2: a person the choreographer added, in today's extras or
 * the kept file's, counts by key; one the plan does not list and the library holds is that drawing). `why`: it names
 * someone or something neither has, so it cannot be kept (or taken): never a guess at whom it meant.
 */
export function usesOf(scene: SceneRefs, plan: Pick<CastPlan, 'characters' | 'props' | 'sets'>, extras: readonly Pick<CastPlanCharacter, 'key' | 'group'>[], cast: Pick<CastIndex, 'characters' | 'props'>): { uses: KeptUses } | { why: string } {
  const uses: KeptUses = { characters: {}, props: {}, set: null, extras: [], poses: [] };
  const added = new Set<string>();
  const poses = new Set<string>();
  for (const actor of scene.actors) {
    const people = peopleOf(actor.character, plan, extras);
    if (!people) {
      const held = cast.characters.find((x) => x.key === actor.character);
      if (!held) return { why: `it stages "${actor.character}", who is not in the plan` };
      uses.characters[held.key] = HELD_ENTRY;
      for (const { pose } of actor.poses) if (held.poses.includes(pose)) poses.add(`${held.key}/${pose}`);
      continue;
    }
    for (const c of people.planned) uses.characters[c.key] = planEntryId('character', c);
    for (const key of people.extras) added.add(key);
    for (const { pose } of actor.poses) {
      for (const key of new Set([actor.character, ...people.planned.map((c) => c.key), ...people.extras])) {
        if (cast.characters.find((x) => x.key === key)?.poses.includes(pose)) poses.add(`${key}/${pose}`);
      }
    }
  }
  for (const prop of scene.props) {
    const entry = plan.props.find((p) => p.key === prop.prop);
    if (!entry && !cast.props.some((p) => p.key === prop.prop)) return { why: `it stages "${prop.prop}", which is not in the plan` };
    uses.props[prop.prop] = entry ? planEntryId('prop', entry) : HELD_ENTRY;
  }
  if (scene.set !== null) {
    const entry = plan.sets.find((s) => s.key === scene.set);
    if (!entry) return { why: `its place "${scene.set}" is not in the plan` };
    uses.set = { key: entry.key, id: planEntryId('set', entry) };
  }
  uses.extras = [...added].sort();
  uses.poses = [...poses].sort();
  return { uses };
}

/**
 * The art director's key of the place a settled scene names (F4). A scene may name the place by its twin (the picture
 * made without the story's own vehicle) or as the story left it (an after set): each is taken back through every
 * after map and every twin map the render made, and accepted only where the art director's plan has that set; else the
 * same from the set the final scene shows. Undefined: neither leads to the plan, so the shot is not kept. Null: the
 * scene names no place.
 */
export function artSetKey(named: string | null, a: { afters: readonly ReadonlyMap<string, { of: string }>[]; origins: readonly ReadonlyMap<string, string>[]; sets: ReadonlySet<string>; shown: string | null }): string | null | undefined {
  if (named === null) return null;
  const root = (key: string): string => {
    let k = key;
    for (let round = 0; round < 16; round++) {
      const was = k;
      for (const after of a.afters) for (let hop = 0; hop < 16 && after.has(k); hop++) k = after.get(k)!.of;
      for (const origin of a.origins) k = origin.get(k) ?? k;
      if (k === was) break;
    }
    return k;
  };
  const own = root(named);
  if (a.sets.has(own)) return own;
  const seen = a.shown === null ? null : root(a.shown);
  return seen !== null && a.sets.has(seen) ? seen : undefined;
}

/**
 * F6: only the staging of the story's last finished render is taken. `last`: that render's id (null: the story has no
 * finished render but this one). A file of any other render (one a failed write left behind, one a later render
 * never replaced because the switch was off or its write failed) is not what the owner last saw: the reason nothing of
 * it is taken, as the take says it. Null: the file is that render's.
 */
export function staleWhy(file: Pick<KeptStaging, 'renderId'>, last: string | null): string | null {
  return last !== file.renderId ? `the kept staging is from render ${file.renderId}, not from the last finished render: all staged` : null;
}

/**
 * KI-896: the render ANIMATION_KEEP_STAGING_FROM names, as one render reads the setting. It is one setting for every
 * story and names a render of one of them: that story's renders read the named render's own copy, and a render of any
 * other story reads its own kept staging, as with no render named (null). `of`: the story the named render is of
 * (null: there is no such render). Every other story's render was told "render X has no kept staging of this story" and
 * staged every shot for as long as the setting stood. `finished`: the named render ended well. Its copy is written
 * just before the render is recorded as finished, so a render that failed after that point has a copy too: a render
 * that did not finish is not one to take from, and the story's own kept staging is read.
 */
export const namedRenderOf = (named: string | undefined, of: string | null, projectId: string, finished: boolean): string | null => (named && of === projectId && finished ? named : null);

/** A Judge's notes as the next render stages them (F7). */
export interface SentBack {
  /** A note for every scene that names no shot: every scene is staged again. */
  all: boolean;
  /**
   * The notes each shot is staged again with (its own, then the notes for every scene that are about it), eight at
   * most.
   */
  byShot: Map<string, string[]>;
}

/**
 * Which shots a Judge's notes send back. A shot's own notes send that shot. A note for every scene ("*") that names
 * shots by their keys (whole tokens, any letter case: "SH018", never "SH0180") is for those shots; one that names none
 * is for every scene, as it always was. No other reading of a note's words is made (decision 2).
 */
export function sentBack(fixes: Readonly<Record<string, readonly string[]>> | undefined, shotKeys: readonly string[]): SentBack {
  const judged = fixes ?? {};
  const escaped = (key: string) => key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const stars = (judged['*'] ?? []).map((note) => ({ note, keys: shotKeys.filter((k) => new RegExp(`(?<![A-Za-z0-9])${escaped(k)}(?![A-Za-z0-9])`, 'i').test(note)) }));
  const byShot = new Map<string, string[]>();
  for (const key of shotKeys) {
    const notes = [...(judged[key] ?? []), ...stars.filter((s) => !s.keys.length || s.keys.includes(key)).map((s) => s.note)].slice(0, 8);
    if (notes.length) byShot.set(key, notes);
  }
  return { all: stars.some((s) => !s.keys.length), byShot };
}

/**
 * The first staging's calls with the staging kept ('on'): each call's shots that are not taken, a call with none left
 * out, and a Judge's notes as they are read now (F7: a note for every scene that names shots is for those shots). In
 * every other mode, and where nothing is taken and nothing is held in reserve (the story has no kept staging, the file
 * is stale, unreadable or of another basis, the job began before the take step existed), the calls are the ones given,
 * untouched: such a render asks its choreographer word for word what it asked before the staging was kept, so a batch
 * an earlier attempt sent is still found by its requests (F5).
 */
export function keptCallsOf<T extends { shots: readonly { key: string }[]; fixes?: ReadonlyMap<string, readonly string[]> }>(calls: T[], take: Pick<KeptTake, 'mode' | 'taken' | 'reserve'> | null, fixes: Readonly<Record<string, readonly string[]>> | undefined): T[] {
  if (take?.mode !== 'on') return calls;
  if (!Object.keys(take.taken).length && !Object.keys(take.reserve).length) return calls;
  const sent = sentBack(fixes, calls.flatMap((c) => c.shots.map((s) => s.key)));
  return calls
    .map((c) => {
      const shots = c.shots.filter((s) => !take.taken[s.key]);
      const told = new Map(shots.flatMap((s) => (sent.byShot.has(s.key) ? [[s.key, sent.byShot.get(s.key)!] as const] : [])));
      const { fixes: _was, ...rest } = c;
      return { ...rest, shots, ...(told.size ? { fixes: told } : {}) } as unknown as T;
    })
    .filter((c) => c.shots.length);
}

/**
 * The take (the reasons in this order): fresh staging asked for; a note for every scene; no file; the file not of the
 * story's last finished render (F6, `stale`); the basis changed (which part); then per shot: no kept answer; what the
 * choreographer is told of it changed; it was staged around what a render could not draw (KI-876) or still broke a
 * staging rule when it was kept (KI-896); the kept scene no longer has the answer's shape (F1: read with today's scene
 * shape, its pops then emptied where the channel draws none); it names a key the plan does not have (KEYGUARD-1: every
 * key goes through the one mapping of an answer's keys first); an entry it uses changed (F12); a pose it used is gone
 * from the library (F9); and a shot sent back with a note is staged again, its kept answer held in reserve (F8).
 */
export function takeKept(a: {
  mode: 'report' | 'on';
  fresh: boolean;
  file: KeptStaging | null;
  stale: string | null;
  basis: StagingBasis;
  /** The staged shots in order: each shot's key and what the choreographer is told of it today (shotKeyOf). */
  shots: readonly { key: string; id: string }[];
  sent: SentBack;
  plan: Pick<CastPlan, 'characters' | 'props' | 'sets'>;
  cast: CastIndex;
  /** Today's scene shape: the saved answer's scene element for this guide. */
  scene: z.ZodType<SceneOutput>;
  popsOff: boolean;
  keys: StoryKeys | null;
}): KeptTake {
  const of = a.shots.length;
  const asked = a.fresh ? ['fresh staging was asked for: all staged again'] : [];
  // KI-896: every take that is decided notes what the choreographer is told today, whatever it takes (keptWriteStop).
  const told = { basis: a.basis.key, ids: Object.fromEntries(a.shots.map((s) => [s.key, s.id] as const)) };
  const none = (why: string, each = why): KeptTake => ({ mode: a.mode, from: a.file?.renderId ?? null, of, wouldKeep: 0, why: [...asked, why], fresh: a.shots.map((s) => ({ shotKey: s.key, why: each })), extras: [], taken: {}, reserve: {}, ...told });
  if (!a.file) return none(a.stale ?? 'the story has no kept staging yet: all staged');
  if (a.stale) return none(a.stale);
  const changed = basisChanges(a.file.basis, a.basis);
  if (changed.length) return none(`what the choreographer is told of every shot changed (${changed.join(', ')}): all staged again`, `what every shot is told changed (${changed.join(', ')})`);
  const file = a.file;
  const held = { characters: new Set(a.cast.characters.map((c) => c.key)), props: new Set(a.cast.props.map((p) => p.key)), sets: new Set(a.cast.sets.map((s) => s.key)) };
  const fits = (shot: { key: string; id: string }): { record: KeptShot } | { why: string } => {
    const record = file.shots[shot.key];
    if (!record) return { why: 'it has no kept staging' };
    if (record.key !== shot.id) return { why: 'what the choreographer is told of it changed' };
    // KI-876: a scene staged again for want of the shot's own place or thing was told to keep away from what that
    // render could not draw. It is not the shot's own staging: the shot is staged afresh.
    if (record.round === 'ownset') return { why: 'it was staged around a place or thing an earlier render could not draw' };
    // KI-896: a scene that still broke a staging rule when its render ended was flagged by that render, not settled
    // on. Taken, it was staged the same way again by every later render: it is staged afresh.
    if (record.left.length) return { why: 'it still broke a staging rule when it was kept' };
    const parsed = a.scene.safeParse(record.scene);
    if (!parsed.success || parsed.data.shotKey !== shot.key) return { why: "its kept scene no longer has the answer's shape" };
    const scene = ownScene(a.keys, a.popsOff ? { ...parsed.data, pops: [] } : parsed.data);
    const now = usesOf(scene, a.plan, file.extras, a.cast);
    if ('why' in now) return now;
    const then = record.uses;
    for (const kind of ['characters', 'props'] as const) {
      const keys = Object.keys(now.uses[kind]);
      if (keys.length !== Object.keys(then[kind]).length || keys.some((k) => !(k in then[kind]))) return { why: `the ${kind === 'characters' ? 'people' : 'things'} it stages are not the ones it was kept with` };
      const moved = keys.find((k) => !sameEntry(then[kind][k]!, now.uses[kind][k]!, held[kind].has(k)));
      if (moved) return { why: `"${moved}" changed in the plan` };
    }
    if ((then.set?.key ?? null) !== (now.uses.set?.key ?? null)) return { why: 'its place is not the one it was kept with' };
    if (then.set && now.uses.set && !sameEntry(then.set.id, now.uses.set.id, held.sets.has(then.set.key))) return { why: `"${then.set.key}" changed in the plan` };
    if (then.extras.some((k) => !now.uses.extras.includes(k)) || now.uses.extras.some((k) => !then.extras.includes(k))) return { why: 'the people added for it are not the ones it was kept with' };
    const gone = then.poses.find((p) => { const [person, pose] = p.split('/'); return !a.cast.characters.find((c) => c.key === person)?.poses.includes(pose ?? ''); });
    if (gone) return { why: `a pose it uses is no longer in the library (${gone})` };
    return { record: { ...record, scene } };
  };
  const take: KeptTake = { mode: a.mode, from: file.renderId, of, wouldKeep: 0, why: [], fresh: [], extras: [], taken: {}, reserve: {}, ...told };
  if (a.fresh) take.why.push('fresh staging was asked for: all staged again');
  else if (a.sent.all) take.why.push('the note was for every scene: all staged again');
  const named = new Set<string>();
  for (const shot of a.shots) {
    const fit = fits(shot);
    const sent = a.fresh || a.sent.all || a.sent.byShot.has(shot.key);
    if ('why' in fit) {
      take.fresh.push({ shotKey: shot.key, why: fit.why });
      continue;
    }
    for (const key of fit.record.uses.extras) named.add(key);
    if (sent) {
      take.reserve[shot.key] = fit.record;
      take.fresh.push({ shotKey: shot.key, why: a.fresh ? 'fresh staging was asked for' : a.sent.all ? 'the note was for every scene' : 'sent back with a note' });
    } else take.taken[shot.key] = fit.record;
  }
  take.wouldKeep = Object.keys(take.taken).length;
  take.extras = file.extras.filter((e) => named.has(e.key));
  if (a.mode === 'report') return { ...take, extras: [], taken: {}, reserve: {} };
  return take;
}

/**
 * Kept records as one answer of the choreographer: their scenes in the order given and the poses they asked for, each
 * once. No new person, thing or place is asked for: the plan has them, and the people the choreographer added come
 * with the take (its `extras`). Null: no record.
 */
export function keptOutput(records: readonly KeptShot[]): ChoreographyOutput | null {
  if (!records.length) return null;
  const poses = new Map<string, NewPoseOutput>();
  for (const r of records) for (const p of r.poses) if (!poses.has(`${p.character}/${p.pose}`)) poses.set(`${p.character}/${p.pose}`, p);
  return { scenes: records.map((r) => r.scene as SceneOutput), newCast: { characters: [], poses: [...poses.values()], props: [], sets: [] } };
}

/**
 * KI-896: a step that reads or applies the kept staging, made safe for the render: its result, or, where it faults,
 * `without` (what the render goes on with, as if nothing was kept) once `failed` was told the fault (it logs it, and
 * lets go of what was taken). Never throws: a fault in the kept staging is no reason to fail a render or to change one.
 */
export function keptSafe<T>(step: () => T, without: T, failed: (err: unknown) => void): T {
  try {
    return step();
  } catch (err) {
    try {
      failed(err);
    } catch {
      // Saying it failed is no reason to fail the render either.
    }
    return without;
  }
}

/** A kept record as the scene of its shot; one that holds no scene of that shot is a fault of the record (thrown). */
function readRecord(key: string, record: KeptShot): KeptShot {
  const scene = record.scene as Partial<SceneOutput> | null | undefined;
  if (!scene || typeof scene !== 'object' || scene.shotKey !== key) throw new Error(`the kept record of ${key} holds no scene of that shot`);
  return record;
}

/**
 * KI-896: what the first staging takes of the take ('on'), read whole before any call is made: the calls still to ask
 * (keptCallsOf) and the taken scenes as one answer, in the story's order. Every taken and reserved record is read here,
 * so one that cannot be read is found while every shot can still be asked: the render then lets go of the take and asks
 * the calls it was given (keptSafe, takeOfNothing). Read after the calls, as it was, such a record failed a render that
 * had already left its shot out of every call. In every other mode, and with nothing taken: the calls as given, and
 * no answer.
 */
export function keptFirstOf<T extends { shots: readonly { key: string }[]; fixes?: ReadonlyMap<string, readonly string[]> }>(calls: T[], take: Pick<KeptTake, 'mode' | 'taken' | 'reserve'> | null, fixes: Readonly<Record<string, readonly string[]>> | undefined, order: readonly string[]): { asked: T[]; taken: ChoreographyOutput | null } {
  if (take?.mode !== 'on') return { asked: calls, taken: null };
  for (const [key, record] of Object.entries(take.reserve)) readRecord(key, record);
  for (const [key, record] of Object.entries(take.taken)) readRecord(key, record);
  const taken = keptOutput(order.flatMap((k) => (take.taken[k] ? [take.taken[k]] : [])));
  return { asked: keptCallsOf(calls, take, fixes), taken };
}

/**
 * F8, read whole (KI-896): the reserved records of these shots as one answer, and the shots it is for. Every record is
 * read before anything is noted of a shot: one that cannot be read throws with no shot put back, where a shot was
 * noted as put back and then given no scene.
 */
export function keptBackOf(take: Pick<KeptTake, 'reserve'> | null, shots: readonly string[]): { back: string[]; answer: ChoreographyOutput | null } {
  const back = shots.filter((k) => take?.reserve[k]);
  return { back, answer: keptOutput(back.map((k) => readRecord(k, take!.reserve[k]!))) };
}

/** KI-896: the reason a render gives where what it took could not be applied (a fault in reading a kept record). */
export const KEPT_NOT_APPLIED = 'the kept staging could not be applied: all staged';

/**
 * KI-896: a take the render lets go of: the same take with nothing taken and nothing in reserve, the reason added, and
 * each shot it had taken listed as staged again. What it says of the file (`from`) and of what the choreographer was
 * told (`basis`, `ids`) stays, so the render's own answers are still kept for the story's next render.
 */
export function takeOfNothing(take: KeptTake, why: string = KEPT_NOT_APPLIED): KeptTake {
  const listed = new Set(take.fresh.map((f) => f.shotKey));
  const again = Object.keys(take.taken).filter((k) => !listed.has(k)).map((shotKey) => ({ shotKey, why: 'its kept staging could not be applied' }));
  return { ...take, wouldKeep: 0, why: [...take.why, why], fresh: [...take.fresh, ...again], extras: [], taken: {}, reserve: {} };
}

/**
 * Each shot's settled answer in a list of answers (F3): the first scene that stages it, as the planner takes it, with
 * the poses that answer asked for which the scene uses. A scene for a shot that was not asked for is nobody's.
 */
export function settledOf(answers: readonly (ChoreographyOutput | null)[], shots: readonly string[]): Map<string, { scene: SceneOutput; poses: NewPoseOutput[] }> {
  const wanted = new Set(shots);
  const out = new Map<string, { scene: SceneOutput; poses: NewPoseOutput[] }>();
  for (const answer of answers) {
    for (const scene of answer?.scenes ?? []) {
      if (!wanted.has(scene.shotKey) || out.has(scene.shotKey)) continue;
      const poses = (answer!.newCast.poses ?? []).filter((p) => scene.actors.some((x) => x.character === p.character && x.poses.some((y) => y.pose === p.pose)));
      out.set(scene.shotKey, { scene, poses });
    }
  }
  return out;
}

/**
 * F3 and F10: whose a shot's settled answer is after the first staging, and the director's read it is kept with: a
 * read of that very scene, or none. `redirected`: the director sent the shot back and the choreographer staged it
 * again; `netted`: the net staged it afresh; `record`: the kept scene it is staged by ('on': taken, or put back from
 * the reserve), which keeps the render and round it is of; `mine`: this render's read of the shot's scene in the first
 * staging, which stands before the read the record came with (a kept scene is read again only when its read is of
 * another version of the review: kept with the old read, it was read again, and paid for, by every later render);
 * `netBack`: the net put the reserve back after the director read the answer it replaces, so `mine` is the read of a
 * scene that was thrown away and is not kept with this one.
 *
 * KI-896: a scene staged again after the director read the shot was read by nobody. It was kept with the read of the
 * scene it replaced (this render's, else the kept scene's), so the story's next render took the new scene as one
 * already read and sent back, and never read it: it is kept with no read, and read then.
 */
export function settledFirst(a: { renderId: string; redirected: boolean; netted: boolean; record: Pick<KeptShot, 'from' | 'round' | 'director'> | undefined; mine: KeptDirectorRead | null; netBack?: boolean }): { from: string; round: string; director: KeptDirectorRead | null } {
  if (a.redirected) return { from: a.renderId, round: 'director', director: null };
  // F10: a scene the net staged was read by no director: the next render's reads it.
  if (a.netted) return { from: a.renderId, round: 'net', director: null };
  if (a.record) return { from: a.record.from, round: a.record.round, director: (a.netBack ? null : a.mine) ?? a.record.director };
  return { from: a.renderId, round: 'first', director: a.mine };
}

/**
 * F3: a shot a re-staging round was accepted for is settled on that round's own answer. `away`: the shot was staged
 * again for want of its own place or thing (KI-876: its scene is kept as the 'ownset' round's whatever round it ends
 * on). KI-896: the round's scene is a new one, read by no director: the read of the scene it replaced was kept with
 * it, and is not any more.
 */
export function settledByRound(a: { renderId: string; round: string; away: boolean }): { from: string; round: string; director: KeptDirectorRead | null } {
  return { from: a.renderId, round: a.away ? 'ownset' : a.round, director: null };
}

/**
 * What a planned or built scene shows: its people, its things (never a piece cut from the set) and whether it has a
 * place.
 */
export function keptShownOf(scene: { template?: string; params?: unknown } | null | undefined): KeptShown {
  if (!scene || scene.template !== 'stage') return { people: 0, props: 0, set: false };
  const p = (scene.params ?? {}) as { actors?: unknown[]; props?: { piece?: unknown }[]; set?: { background?: string | null } };
  return { people: p.actors?.length ?? 0, props: (p.props ?? []).filter((x) => !x.piece).length, set: !!p.set?.background };
}

/**
 * The net (F13): whether a taken shot lost what its kept scene gave. It did where today's plan stages it simply (the
 * kept scene could not be planned), shows fewer people or things than the scene did, or has no place where it had one.
 */
export function lostKept(shown: KeptShown, planned: { template?: string; params?: unknown; source?: string } | null | undefined): string | null {
  if (!planned || planned.source === 'fallback') return 'its kept scene could not be planned';
  const now = keptShownOf(planned);
  if (now.people < shown.people) return 'its kept scene shows fewer people than it did';
  if (now.props < shown.props) return 'its kept scene shows fewer things than it did';
  if (shown.set && !now.set) return 'its kept scene has no place where it had one';
  return null;
}

/**
 * KI-896: whether a failure in the net (F13) is thrown on, so that the job runs again, where the net caught every
 * failure and left the kept scenes as they were planned. Only a failure of its model calls (`calling`) that a retry may
 * fix (`retryable`: the runner's isRetryable), and only while the job has an attempt left: every other choreographer
 * call of a render throws such a failure on, and one provider timeout left a taken shot found short as it was for
 * good. On the job's last attempt, and for a fault in the net's own bookkeeping, the render goes on with the kept
 * scenes as planned: never a reason to fail one.
 */
export const netFailureThrown = (a: { calling: boolean; retryable: boolean; attempts: number; maxAttempts: number }): boolean => a.calling && a.retryable && a.attempts < a.maxAttempts;

/** KI-896: why nothing of a render is kept where its take does not say what the choreographer was told. */
export const KEPT_WRITE_UNKNOWN = 'this job did not note what its choreographer was told when it began';
/** KI-896: why nothing of a render is kept where what the choreographer is told changed between the job's attempts. */
export const KEPT_WRITE_CHANGED = 'what the choreographer is told changed while this job was carried on';

/**
 * KI-896: whether the write at the end of a render is stopped, and why (null: it goes ahead). A job carried on after a
 * failure or a restart reuses the choreographer's answers its earlier attempt saved, asked with what that attempt was
 * told, and the write keys every answer by what today's attempt is told. Where the two differ (the guide, the plan or
 * the model changed between the attempts), or the take does not say what was told when it was decided (a take saved
 * before that was noted, a job that began before the take existed), nothing is written: an answer filed under words it
 * was not asked with was taken by every later render of the story, as the answer to them.
 */
export function keptWriteStop(take: Pick<KeptTake, 'basis' | 'ids'>, now: { basis: Pick<StagingBasis, 'key'>; ids: ReadonlyMap<string, string> }): string | null {
  const then = take.ids;
  if (take.basis === undefined || then === undefined) return KEPT_WRITE_UNKNOWN;
  const same = take.basis === now.basis.key && Object.keys(then).length === now.ids.size && [...now.ids].every(([key, id]) => then[key] === id);
  return same ? null : KEPT_WRITE_CHANGED;
}

/** KI-896: why a taken shot's staging is not kept where it lost what it showed and no new staging could be had. */
export const KEPT_SHORT = 'its kept scene lost what it showed and could not be staged afresh';
/**
 * KI-896: the taken shots the net found short and could not stage afresh (its call failed for good, or was refused by
 * the ceiling, or gave no scene for them). Such a shot is rendered short. Written back, it was kept with what it shows
 * now, so the story's next render found nothing lost and it stayed short for good: it is not written, and the next
 * render stages it.
 */
export const shortOf = (lost: readonly string[], netted: ReadonlySet<string>): string[] => lost.filter((k) => !netted.has(k));

/** KI-896: why a shot's staging is not kept where it still breaks a staging rule at the end of its render. */
export const KEPT_RULE_BROKEN = 'it still breaks a staging rule';
/** KI-896: why it is not kept where the look check scored its scene broken. */
export const KEPT_LOOK_BROKEN = 'the look check scored its scene broken';

/**
 * KI-896: why a shot's staging is not kept though the render ended on it (null: it is kept). A staging the render
 * itself flagged is not one it settled on: a shot that still breaks a staging rule (`left`), and one whose scene the
 * look check scored broken (under the bar with a score of LOOK_BROKEN_MAX or lower, as the report's tiers have it).
 * Kept, it was taken by every later render with no call, and so staged the same way for good. A scene the look check
 * did not score, or scored short of the bar and not broken, is kept as before.
 */
export function flaggedWhy(shot: { key: string; scene?: string | null }, a: { left: readonly { shotKey: string }[]; look: readonly { id: string; shotKey: string | null; score: number; ok: boolean }[] }): string | null {
  if (a.left.some((p) => p.shotKey === shot.key)) return KEPT_RULE_BROKEN;
  const broken = a.look.some((x) => (x.shotKey === shot.key || (!!shot.scene && x.id === shot.scene)) && !x.ok && x.score <= LOOK_BROKEN_MAX);
  return broken ? KEPT_LOOK_BROKEN : null;
}

/** The reasons of a list, counted, the commonest first ("12 what the choreographer is told of it changed; 3 …"). */
export function reasonCounts(list: readonly { why: string }[]): string {
  const counts = new Map<string, number>();
  for (const { why } of list) counts.set(why, (counts.get(why) ?? 0) + 1);
  return [...counts.entries()].sort((x, y) => y[1] - x[1] || x[0].localeCompare(y[0])).map(([why, n]) => `${n} ${why}`).join('; ');
}

/** The take in one line, as the render says it. */
export function keptLine(take: Pick<KeptTake, 'mode' | 'from' | 'of' | 'wouldKeep' | 'why' | 'fresh'>): string {
  const why = take.why.length ? ` (${take.why.join('; ')})` : '';
  const again = take.fresh.length && !take.why.length ? `; staged again: ${reasonCounts(take.fresh)}` : '';
  if (take.mode === 'report') return `Kept staging (report only: every shot is staged as before): ${take.wouldKeep} of ${take.of} shot(s) would be taken from the story's kept staging${why}${again}`;
  return `Kept staging: ${take.wouldKeep} of ${take.of} shot(s) taken from the story's kept staging with no model call${why}${again}`;
}
