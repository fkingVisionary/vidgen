import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { ChannelStyleGuideContent } from '@docengine/core';
import type { StorageProvider } from '@docengine/providers';
import { sfxOf } from '../sfx/prompt.ts';
import { stagingRules } from '../visual-policy.ts';
import { PAIR, unseenOf } from './plan.ts';
import { choreographyPrompt, choreographySystemPrompt, shotBrief } from './prompts.ts';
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
 * and there is no table for it. Everything here is pure or catches its own failures: a file that cannot be read keeps
 * nothing and one that cannot be written is said, and neither stops or changes a render.
 */

/** The kept staging's format: a file of another version is not read. */
export const STAGE_KEEP_VERSION = 1;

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
  director: KeptDirectorRead.nullable(),
  /** The staging rules it still broke at the end of that render (said, not acted on: the checks run again). */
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
});
export type KeptTake = z.infer<typeof KeptTake>;

/** A take of nothing, with the one reason. */
export function emptyTake(mode: 'report' | 'on', of: number, why: string): KeptTake {
  return { mode, from: null, of, wouldKeep: 0, why: [why], fresh: [], extras: [], taken: {}, reserve: {} };
}

/**
 * What reading a kept staging gave: the file; none and no problem (nothing is kept there yet); or none and why the
 * file that is there could not be used (the storage failed, or it is not a kept staging this version reads).
 */
export interface KeptRead {
  file: KeptStaging | null;
  problem: string | null;
}

/** The reason a render gives where the story's kept staging is there and could not be read (never 'none yet'). */
export const KEPT_UNREADABLE = 'the kept staging could not be read: all staged';

async function read(storage: Pick<StorageProvider, 'get' | 'head'>, key: string, projectId: string): Promise<KeptRead> {
  let step = 'the storage did not answer';
  try {
    if (!(await storage.head(key))) return { file: null, problem: null };
    const bytes = await storage.get(key);
    step = 'the file is cut off or is not JSON';
    const parsed = KeptStaging.safeParse(JSON.parse(Buffer.from(bytes).toString('utf8')));
    if (!parsed.success) return { file: null, problem: 'the file is not a kept staging this version reads' };
    if (parsed.data.projectId !== projectId) return { file: null, problem: "the file is another story's" };
    return { file: parsed.data, problem: null };
  } catch (err) {
    // What failed is said by the step, never by the file's own text; a storage's message is cut short.
    const said = step.startsWith('the storage') && err instanceof Error && err.message ? `: ${err.message.slice(0, 200)}` : '';
    return { file: null, problem: `${step}${said}` };
  }
}

/** The story's kept staging as it was read: the file, none yet, or why the one there could not be used. */
export const readKeptStaging = (storage: Pick<StorageProvider, 'get' | 'head'>, projectId: string): Promise<KeptRead> => read(storage, keptStagingKey(projectId), projectId);

/**
 * The story's kept staging (tests; a render reads it through readKeptStaging); null: none, another version's, another
 * story's, or one that could not be read.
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
 * Keeps a story's staging: the render's own copy, then the one the story's next render reads. Each write is tried up
 * to `tries` times. True only where the story's file was written; never throws (a render is not failed for it).
 */
export async function saveKeptStaging(storage: Pick<StorageProvider, 'put'>, kept: KeptStaging, tries = 3): Promise<boolean> {
  const body = JSON.stringify(kept);
  const put = async (key: string): Promise<boolean> => {
    for (let attempt = 1; attempt <= tries; attempt++) {
      try {
        await storage.put(key, body, { contentType: 'application/json', metadata: { render: kept.renderId } });
        return true;
      } catch {
        // tried again below
      }
    }
    return false;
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
}): { basis: StagingBasis; ids: Map<string, string>; sound: boolean; popsOff: boolean } {
  const popsOff = popFreeSchema(a.guide) !== null;
  const sound = sfxOf(a.guide.profile) !== null;
  const frame = choreographyPrompt({ title: a.title, section: 'S', shots: [], words: [], subjects: [], cast: { characters: [], props: [], sets: [] }, guide: a.guide, plan: { ...BASIS_PLAN, period: a.plan.period } });
  const basis = stagingBasis({
    versions: a.versions.join('+'),
    system: basisPart(choreographySystemPrompt(a.guide)),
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
  const ids = new Map(a.shots.map((s) => [s.key, shotKeyOf(shotBrief(s, a.words, subjects, people, unseen), a.plan.sets.filter((x) => x.shots.includes(s.key)).map((x) => x.key))] as const));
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
 * they may be staged in, which the planner checks on every scene, kept or new.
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
    return `${short([p.key, p.sizeVsPerson, p.large ?? false])}.${short([p.name, p.description])}`;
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
 * choreographer is told of it changed; the kept scene no longer has the answer's shape (F1: read with today's scene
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
  const none = (why: string, each = why): KeptTake => ({ mode: a.mode, from: a.file?.renderId ?? null, of, wouldKeep: 0, why: [...asked, why], fresh: a.shots.map((s) => ({ shotKey: s.key, why: each })), extras: [], taken: {}, reserve: {} });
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
  const take: KeptTake = { mode: a.mode, from: file.renderId, of, wouldKeep: 0, why: [], fresh: [], extras: [], taken: {}, reserve: {} };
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
