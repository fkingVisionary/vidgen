import { z } from 'zod';
import { noSuchObject, type StorageProvider } from '@docengine/providers';
import { MAX_PLAN_CHARACTERS } from './direction.ts';
import { choreographed } from './plan.ts';
import { needOfPath } from './types.ts';
import type { CastIndex, CastPlan, CastPlanCharacter, ShotInput } from './types.ts';

/**
 * KEEP-1 (KI-886): a story keeps its cast from one render to the next. The owner, after story 1's eighth render: "the
 * cast and crew should not have to be re made between renders? We have basically been happy with the characters for
 * ages but we keep re genning shit it's a waste". A finished render cleared its saved steps (the checkpoint), so the
 * next render of the same story ran the art director again: story 1's eighth render designed its people and places
 * anew (17 places where the seventh had 30) and drew 47 new pictures, 19 of which the image provider could not make.
 *
 * Now the cast plan a render is made with is kept for its story (storage, one file per project) as soon as the art
 * director's plan is settled. A later render of the same shots takes it as it is, with no model call: the same people,
 * places and things, whose pictures the library already holds, so only a picture that is missing or fails its checks
 * is drawn. Where the shots changed (another storyboard version) or no plan was kept yet (the first render after this
 * change), the art director is told the story's cast so far (the kept plan, else the last finished render's people,
 * places and things) and code holds the answer to it: each subject is played by the same person, each shot keeps its
 * place, and a new person, place or thing is drawn only for what none of them is.
 */

export const KEEP_VERSION = 1;

/** Where a story's kept cast plan is stored. */
export const keptCastKey = (projectId: string) => `animation/keep/${projectId}/cast.json`;

const Character = z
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

/** A cast plan as stored (CastPlan as JSON; fields added to it later are kept as they are). */
export const StoredCastPlan = z
  .object({
    source: z.enum(['ai', 'derived']),
    period: z.string(),
    characters: z.array(Character),
    unseen: z.array(z.object({ subjectKey: z.string(), name: z.string(), why: z.string(), characters: z.array(z.string()) }).passthrough()).optional(),
    props: z.array(z.object({ key: z.string().min(1), name: z.string(), description: z.string(), reuse: z.boolean(), sizeVsPerson: z.number(), large: z.boolean().optional() }).passthrough()),
    sets: z.array(z.object({ key: z.string().min(1), name: z.string(), description: z.string(), reuse: z.boolean(), shots: z.array(z.string()) }).passthrough()),
    notes: z.array(z.string()),
  })
  .passthrough();

export const KeptCast = z.object({
  version: z.literal(KEEP_VERSION),
  projectId: z.string(),
  /** The render that settled it, and the storyboard version it was made for. */
  renderId: z.string(),
  storyboardVersion: z.number().int(),
  /** The staged shots it was made for, in order, and the subjects each shows. */
  shots: z.array(z.string()),
  subjects: z.record(z.string(), z.array(z.string())),
  plan: StoredCastPlan,
  savedAt: z.string(),
  /**
   * KEYGUARD-1 (KI-895): the story's tag, where the plan's keys are the story's own (story-keys.ts). Absent: a plan kept
   * before the tags, whose story keeps its plain keys as they were.
   */
  guard: z.string().optional(),
});
export type KeptCast = z.infer<typeof KeptCast>;

/** The shots the art director casts (the staged ones), by key. */
export const stagedKeys = (shots: readonly ShotInput[]): string[] => shots.filter(choreographed).map((s) => s.key);

/** The subjects each staged shot shows, by its key (sorted). */
export const stagedSubjects = (shots: readonly ShotInput[]): Record<string, string[]> =>
  Object.fromEntries(shots.filter(choreographed).map((s) => [s.key, [...new Set(s.subjects.map((x) => x.subjectKey))].sort()]));

/**
 * True where a kept plan was made for exactly these staged shots, each showing the same subjects: it is taken as it is.
 * A storyboard that changed them (other shots, or other people in a shot) asks the art director, held to the kept cast.
 */
export function keptFits(kept: Pick<KeptCast, 'shots' | 'subjects'>, shots: readonly ShotInput[]): boolean {
  const want = stagedSubjects(shots);
  const keys = Object.keys(want);
  if (kept.shots.length !== keys.length || !kept.shots.every((k) => k in want)) return false;
  return keys.every((k) => (kept.subjects[k] ?? []).join('|') === want[k]!.join('|'));
}

/**
 * The bytes kept under a key, or null where nothing is. A storage that does not answer is an error, thrown as it is
 * (KI-970): it was read as "none kept", and the story's people and places were then designed, drawn and paid again.
 */
export async function keptBytes(
  storage: Pick<StorageProvider, 'get' | 'head'>, key: string,
): Promise<Uint8Array | null> {
  if (!(await storage.head(key))) return null;
  try {
    return await storage.get(key);
  } catch (err) {
    if (noSuchObject(err)) return null;
    throw err;
  }
}

/**
 * The story's kept cast, or null where none is stored or the file is no kept cast of this story (then the art director
 * is asked as before). Throws where the storage does not answer.
 */
export async function loadKeptCast(storage: Pick<StorageProvider, 'get' | 'head'>, projectId: string): Promise<KeptCast | null> {
  const bytes = await keptBytes(storage, keptCastKey(projectId));
  if (!bytes) return null;
  try {
    const parsed = KeptCast.safeParse(JSON.parse(Buffer.from(bytes).toString('utf8')));
    return parsed.success && parsed.data.projectId === projectId ? parsed.data : null;
  } catch {
    return null;
  }
}

export async function saveKeptCast(storage: Pick<StorageProvider, 'put'>, kept: KeptCast): Promise<void> {
  await storage.put(keptCastKey(kept.projectId), JSON.stringify(kept), { contentType: 'application/json', metadata: { render: kept.renderId } });
}

/**
 * A kept plan as this render takes it: every item the library now holds approved is reused, never drawn again, and
 * only those (as the art director's checked plan has it): one whose picture has since left the library is drawn anew.
 */
export function asReused(plan: CastPlan, cast: CastIndex): CastPlan {
  const has = (list: readonly { key: string }[], key: string) => list.some((x) => x.key === key);
  return {
    ...plan,
    characters: plan.characters.map((c) => ({ ...c, reuse: has(cast.characters, c.key) })),
    props: plan.props.map((p) => ({ ...p, reuse: has(cast.props, p.key) })),
    sets: plan.sets.map((s) => ({ ...s, reuse: has(cast.sets, s.key) })),
  };
}

/** The story's cast so far, as the art director is told it and code holds its answer to it. */
export interface StoryCast {
  /** Where it comes from, as the notes say it ("the cast kept for this story", "render <id>"). */
  from: string;
  /** KI-896: the period the story's plan was made with (a kept plan's; none for a cast read from a render's report). */
  period?: string;
  characters: (Pick<CastPlanCharacter, 'key' | 'name' | 'subjectKey' | 'basis' | 'description' | 'costume' | 'features'> & { alsoPlays: string[]; role?: string; genericFigure?: string | null; group?: string | null })[];
  /** Each place with the staged shots it was the place of; `view`: a kept plan's, asked for as one wide view. */
  sets: { key: string; name: string; description: string; shots: string[]; view?: 'WIDE' }[];
  props: { key: string; name: string; description: string; sizeVsPerson?: number; large?: boolean }[];
}

/** The story's cast from a kept plan (made for other shots: the storyboard changed). */
export function storyCastOfPlan(plan: CastPlan, from: string): StoryCast {
  return {
    from,
    period: plan.period,
    characters: plan.characters.map((c) => ({ key: c.key, name: c.name, subjectKey: c.subjectKey, alsoPlays: c.alsoPlays ?? [], basis: c.basis, description: c.description, costume: c.costume, features: c.features, role: c.role, genericFigure: c.genericFigure, group: c.group })),
    sets: plan.sets.map(({ key, name, description, shots, view }) => ({
      key,
      name,
      description,
      shots: [...shots],
      ...(view ? { view } : {}),
    })),
    props: plan.props.map((p) => ({ key: p.key, name: p.name, description: p.description, sizeVsPerson: p.sizeVsPerson, ...(p.large ? { large: true } : {}) })),
  };
}

/** What an earlier render recorded of its cast: its report's cast plan and the scenes it rendered. */
export interface RenderCastRecord {
  id: string;
  report: unknown;
  spec: unknown;
}

const ReportCast = z.object({
  castPlan: z.object({
    characters: z.array(z.object({ key: z.string(), name: z.string(), basis: z.string(), subjectKey: z.string().nullable(), alsoPlays: z.array(z.string()).optional(), costume: z.string(), features: z.string(), description: z.string() }).passthrough()),
  }).passthrough(),
}).passthrough();
const SpecScenes = z.object({ scenes: z.array(z.object({ shotKey: z.string().nullable(), template: z.string(), params: z.unknown() }).passthrough()) }).passthrough();

/**
 * The story's cast as an earlier render was made with it (the first render after KEEP-1 has no kept plan): who played
 * each subject (its report's cast plan), the place each staged shot was set in and the things its scenes showed (its
 * scenes' pictures), each named as the library has it. Only what the library still holds approved is kept; null where
 * the render recorded no cast plan.
 */
export function storyCastOfRender(r: RenderCastRecord, cast: CastIndex): StoryCast | null {
  const report = ReportCast.safeParse(r.report);
  if (!report.success) return null;
  const approved = { characters: new Set(cast.characters.map((c) => c.key)), sets: new Map(cast.sets.map((s) => [s.key, s] as const)), props: new Map(cast.props.map((p) => [p.key, p] as const)) };
  const setShots = new Map<string, string[]>();
  const propKeys = new Set<string>();
  const scenes = SpecScenes.safeParse(r.spec);
  for (const scene of scenes.success ? scenes.data.scenes : []) {
    if (scene.template !== 'stage' || !scene.shotKey) continue;
    const p = scene.params as { set?: { background?: unknown }; props?: { sprite?: unknown }[] } | null;
    const set = typeof p?.set?.background === 'string' ? needOfPath(p.set.background) : null;
    if (set?.kind === 'set' && approved.sets.has(set.key)) {
      const shots = setShots.get(set.key) ?? [];
      if (!shots.includes(scene.shotKey)) setShots.set(set.key, [...shots, scene.shotKey]);
    }
    for (const prop of p?.props ?? []) {
      const need = typeof prop.sprite === 'string' ? needOfPath(prop.sprite) : null;
      if (need?.kind === 'prop' && approved.props.has(need.key)) propKeys.add(need.key);
    }
  }
  return {
    from: `render ${r.id}`,
    characters: report.data.castPlan.characters
      .filter((c) => approved.characters.has(c.key))
      .map((c) => ({ key: c.key, name: c.name, subjectKey: c.subjectKey, alsoPlays: c.alsoPlays ?? [], basis: c.basis as CastPlanCharacter['basis'], description: c.description, costume: c.costume, features: c.features })),
    sets: [...setShots].map(([key, shots]) => ({ key, name: approved.sets.get(key)!.name, description: approved.sets.get(key)!.description, shots })),
    props: [...propKeys].map((key) => ({ key, name: approved.props.get(key)!.name, description: approved.props.get(key)!.description })),
  };
}

/** The library items a render's scenes show ("kind:key"), from its spec's pictures; a person is shown in any of their poses. */
export function itemsShown(spec: unknown): Set<string> {
  const out = new Set<string>();
  const left: unknown[] = [spec];
  while (left.length) {
    const v = left.pop();
    if (typeof v === 'string') {
      const need = needOfPath(v);
      if (!need) continue;
      out.add(`${need.kind}:${need.key}`);
      if (need.kind === 'pose') out.add(`character:${need.key.split('/')[0]}`);
    } else if (v && typeof v === 'object') left.push(...Object.values(v));
  }
  return out;
}

const ReportFlags = z.object({ castReview: z.object({ flagged: z.array(z.object({ kind: z.string(), key: z.string(), fixed: z.boolean(), kept: z.boolean().optional() })) }).optional() });

/**
 * KI-965: whether a drawing stands: the newest finished video of this story that shows its item (`finished`, newest
 * first) was finished after the drawing was made, and that render's own review did not leave it with a fault it could not
 * put right. The review of a later render's cast then says what it thinks of it and draws nothing: the review is one look
 * of a small model at a sheet of small pictures, it says something else each time, and a person drawn again takes every
 * pose of theirs with them. `madeAt` null: not known, so nothing is kept for it.
 */
export function drawingStands(item: { kind: string; key: string; madeAt: Date | null }, finished: readonly { finishedAt: Date | null; shown: ReadonlySet<string>; report: unknown }[]): boolean {
  const last = finished.find((r) => r.shown.has(`${item.kind}:${item.key}`));
  if (!last?.finishedAt || !item.madeAt || item.madeAt > last.finishedAt) return false;
  const report = ReportFlags.safeParse(last.report);
  return !(report.success && report.data.castReview?.flagged.some((f) => f.kind === item.kind && f.key === item.key && !f.fixed && !f.kept));
}

/** The art director's brief of the story's cast so far (KEEP-1): what it keeps, by exact key. */
export function storyCastBrief(story: StoryCast): string {
  return [
    "THE STORY'S CAST SO FAR (drawn for this story by its earlier renders; every one is in the library): KEEP IT. Cast each subject below with the same person (reuse: true, the exact key, the same description, costume and features), each shot listed with the same place (reuse: true, the exact key) and the same things wherever the story has them (reuse: true, the exact key). A new person, place or thing only for a subject, shot or object none of these is.",
    'People:',
    ...(story.characters.length ? story.characters.map((c) => `- ${c.key} — ${c.name}${c.subjectKey ? ` plays ${c.subjectKey}` : ' (an extra the shots need)'}${c.alsoPlays.length ? `, also ${c.alsoPlays.join(', ')}` : ''}: ${c.description.slice(0, 200)}; costume: ${c.costume.slice(0, 160)}; features: ${c.features.slice(0, 120)}`) : ['- none']),
    'Places:',
    ...(story.sets.length ? story.sets.map((s) => `- ${s.key} — ${s.name}: shots ${s.shots.join(', ')}`) : ['- none']),
    'Things:',
    ...(story.props.length ? story.props.map((p) => `- ${p.key} — ${p.name}`) : ['- none']),
  ].join('\n');
}

/** A thing's name as two names are compared ("A white van" and "white van" are one thing). */
const nameOf = (s: string) => s.toLowerCase().replace(/^(a|an|the)\s+/, '').replace(/[^a-z0-9]+/g, ' ').trim();

/**
 * The art director's plan held to the story's cast (KEEP-1): every subject the story's cast played is played by the
 * same person again (a group by the same members), unless the plan now leaves that subject unseen; a person of the
 * plan for a subject one of them plays is dropped, and so is a subject from its other parts; every staged shot the
 * story's cast set somewhere is set there again; a new thing named as one of the story's things is that thing. Only
 * what the library holds approved is kept (a picture that failed is drawn as the plan describes it). Pure.
 *
 * `hold` (KI-896, for a render that takes the story's kept staging): the plan also keeps the story's period, and each
 * of the story's things the size the story has it at. The art director words the period and sizes its things anew on
 * every ask, and both are told to the choreographer: asked again for a storyboard that changed, it need only word the
 * same story's period another way ("Amsterdam, 1634–1637" for "Haarlem and Amsterdam, 1634–1637") for every shot's
 * kept staging to be staged again. Without `hold` the plan's own period and sizes stand, as they always did.
 */
export function withStoryCast(plan: CastPlan, story: StoryCast, a: { cast: CastIndex; shots: readonly ShotInput[]; hold?: boolean }): { plan: CastPlan; notes: string[] } {
  const notes: string[] = [];
  const approved = { characters: new Set(a.cast.characters.map((c) => c.key)), sets: new Set(a.cast.sets.map((s) => s.key)), props: new Set(a.cast.props.map((p) => p.key)) };
  const staged = new Set(stagedKeys(a.shots));
  const inShots = new Set(a.shots.flatMap((s) => s.subjects.map((x) => x.subjectKey)));
  const unseen = new Set((plan.unseen ?? []).map((u) => u.subjectKey));
  const playable = (k: string) => inShots.has(k) && !unseen.has(k);
  const kept = story.characters.filter((c) => approved.characters.has(c.key) && (c.subjectKey === null ? true : playable(c.subjectKey)));
  // Every subject the story's people play, as their own or as one of their other parts.
  const covered = new Set(kept.flatMap((c) => [...(c.subjectKey ? [c.subjectKey] : []), ...c.alsoPlays.filter(playable)]));
  const keptKeys = new Set(kept.map((c) => c.key));
  const characters: CastPlanCharacter[] = [];
  for (const k of kept) {
    // The plan's own words for the part (its role, its figure for a real person, its group) where it casts the same subject.
    const same = plan.characters.find((c) => c.key === k.key) ?? (k.subjectKey ? plan.characters.find((c) => c.subjectKey === k.subjectKey) : undefined);
    characters.push({
      key: k.key,
      name: k.name,
      subjectKey: k.subjectKey,
      ...(k.alsoPlays.filter(playable).length ? { alsoPlays: k.alsoPlays.filter(playable) } : {}),
      basis: k.basis,
      reuse: true,
      description: k.description,
      costume: k.costume,
      features: k.features,
      role: k.role ?? same?.role ?? k.name,
      genericFigure: k.genericFigure !== undefined ? k.genericFigure : (same?.genericFigure ?? null),
      group: k.group !== undefined ? k.group : (same?.group ?? null),
    });
  }
  const keptExtras = new Set(kept.filter((c) => c.subjectKey === null).map((c) => nameOf(c.name)));
  let replaced = 0;
  for (const c of plan.characters) {
    if (keptKeys.has(c.key)) continue;
    // A subject the story's people play is theirs; an extra named as one of the story's extras is that extra.
    if ((c.subjectKey && covered.has(c.subjectKey)) || (c.subjectKey === null && keptExtras.has(nameOf(c.name)))) {
      replaced += 1;
      continue;
    }
    const alsoPlays = (c.alsoPlays ?? []).filter((s) => !covered.has(s));
    characters.push({ ...c, ...(c.alsoPlays ? { alsoPlays } : {}) });
  }
  if (replaced) notes.push(`${replaced} person(s) of the new plan replaced by the story's own (${story.from}): the same subjects are played by the same people`);
  // Within the cast's limit: the people who play the story's subjects first (its own, then new ones), then the extras.
  const extra = (c: CastPlanCharacter) => c.subjectKey === null;
  const ordered = [...characters.filter((c) => keptKeys.has(c.key) && !extra(c)), ...characters.filter((c) => !keptKeys.has(c.key) && !extra(c)), ...characters.filter((c) => keptKeys.has(c.key) && extra(c)), ...characters.filter((c) => !keptKeys.has(c.key) && extra(c))];
  const over = ordered.slice(MAX_PLAN_CHARACTERS);
  if (over.length) notes.push(`${over.length} character(s) over the cast's ${MAX_PLAN_CHARACTERS} left out: ${over.map((c) => c.key).join(', ')}`);
  characters.splice(0, characters.length, ...ordered.slice(0, MAX_PLAN_CHARACTERS));
  const added = characters.filter((c) => !keptKeys.has(c.key) && !c.reuse).map((c) => c.key);
  if (added.length) notes.push(`new people for subjects the story's cast does not play: ${added.join(', ')}`);

  // Each staged shot the story's cast set somewhere keeps its place; the plan's sets keep the shots left to them. A
  // place planned as one wide view stays one (KI-981): the plan is all that says so when its drawing is made again (its
  // owner asks, the review flags it, the channel's image model changes; setNeedOfRow), and without it the place came
  // back as the part where its people stand, with no room for the helicopter in it.
  const wide = new Set([...story.sets, ...plan.sets].filter((s) => s.view === 'WIDE').map((s) => s.key));
  const keptSets: CastPlan['sets'] = story.sets
    .filter((s) => approved.sets.has(s.key))
    .map(({ key, name, description, shots }) => ({
      key,
      name,
      description,
      reuse: true,
      shots: shots.filter((k) => staged.has(k)),
      ...(wide.has(key) ? { view: 'WIDE' as const } : {}),
    }))
    .filter((s) => s.shots.length);
  const placed = new Set(keptSets.flatMap((s) => s.shots));
  const sets: CastPlan['sets'] = [...keptSets];
  for (const s of plan.sets) {
    const own = keptSets.find((k) => k.key === s.key);
    if (own) {
      own.shots = [...own.shots, ...s.shots.filter((k) => !placed.has(k) && staged.has(k))];
      continue;
    }
    const shots = s.shots.filter((k) => !placed.has(k));
    if (shots.length) sets.push({ ...s, shots });
  }
  const dropped = plan.sets.filter((s) => !sets.some((x) => x.key === s.key)).map((s) => s.key);
  if (dropped.length) notes.push(`places of the new plan not used, its shots kept in the story's own places: ${dropped.join(', ')}`);

  // A new thing named as one of the story's things is that thing (its picture is in the library).
  const things = new Map(story.props.filter((p) => approved.props.has(p.key)).map((p) => [nameOf(p.name), p] as const));
  // KI-896 (`hold`): the story's own things by key, for the size the story has each at.
  const own = new Map(story.props.filter((p) => approved.props.has(p.key)).map((p) => [p.key, p] as const));
  const resized: string[] = [];
  const props: CastPlan['props'] = [];
  for (const p of plan.props) {
    const same = !p.reuse ? things.get(nameOf(p.name)) : undefined;
    let prop = same ? { ...p, key: same.key, name: same.name, description: same.description, reuse: true } : p;
    // One of the story's things (named as one, or asked for by its key) at the size the story has it at; a story's cast
    // read from a render's report holds no sizes, and its things keep the plan's.
    const was = a.hold ? (same ?? own.get(p.key)) : undefined;
    const held = was?.sizeVsPerson !== undefined && (was.sizeVsPerson !== prop.sizeVsPerson || !!was.large !== !!prop.large);
    if (was && held) {
      const { large: _large, ...rest } = prop;
      prop = { ...rest, sizeVsPerson: was.sizeVsPerson!, ...(was.large ? { large: true } : {}) };
    }
    if (props.some((x) => x.key === prop.key)) continue;
    props.push(prop);
    if (held) resized.push(prop.key);
  }
  if (resized.length) notes.push(`${resized.length} thing(s) of the story kept at the size the story has them at (${story.from}): ${resized.join(', ')}`);
  const period = a.hold && story.period !== undefined ? story.period : plan.period;
  if (period !== plan.period) notes.push(`the story's period kept as it was (${story.from}): "${period}", where the new plan said "${plan.period}"`);
  return { plan: { ...plan, period, characters, sets, props, notes: [...plan.notes, ...notes] }, notes };
}
