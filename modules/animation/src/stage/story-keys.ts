import { createHash } from 'node:crypto';
import type { AnimationCheck } from '@docengine/core';
import type { ChoreographyOutput, SceneOutput } from './schemas.ts';
import { needOfPath, spritePath, type CastIndex, type CastNeed, type CastPlan, type CastPlanCharacter, type StoryKeys } from './types.ts';

/**
 * KEYGUARD-1 (KI-895): each story keeps its own drawings.
 *
 * A drawing in a channel's library was found by its key alone. A new story whose plan, or whose staging, asked for
 * "the-judge", "police-car" or "office" was handed story 1's judge, car and office without a word (any APPROVED row of
 * that key was used, whatever the request said), and a failed check on it repainted story 1's row in place.
 *
 * Now every story has a tag ('s' and six hex of its id) and a story made from here on files every drawing under a key
 * that ends in its tag ("the-judge-sab12cd"), and sees, uses, re-checks, marks and repaints only rows whose key ends
 * in it. A story made before the tags (it has a kept cast plan without the mark, or a finished render without the
 * record) keeps its plain keys exactly as they were; the one change for it is that rows carrying a tag are another
 * story's and are left alone. The channel's presenter and its own sets are the channel's (their own path, untouched).
 * Version 1 shares nothing between stories.
 *
 * This file is the one place a key is turned into a story's own: the plan (direction.ts), code's derived people, places
 * and things and every staging answer (plan.ts), a place's other pictures (set-vehicles.ts, state.ts), the estimate
 * (estimate.ts) and the render's last stop before the library (job.ts, ensureCast) all go through it.
 */

/** The longest cast key (CastKey), and the shape of one: lowercase words joined by hyphens. */
const KEY_MAX = 60;
const KEY_SHAPE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
/**
 * A key carries a tag where it ends in "-s" and six hex with at least one digit among them. The digit keeps a plain
 * word out ("the-states-that-seceded", "the-miners-who-scabbed" end in 's' and six letters a to f): a story made before
 * the tags must never lose a drawing of its own to that.
 */
const TAG_AT_END = /-(s(?=[0-9a-f]{0,5}[0-9])[0-9a-f]{6})$/;

/**
 * The story's tag: 's' and the first six hex of the hash of its id that hold a digit (the very first six, but for 3 ids
 * in 1,000).
 */
export function storyTag(projectId: string): string {
  const hex = createHash('sha256').update(projectId).digest('hex');
  for (let i = 0; i + 6 <= hex.length; i++) if (/[0-9]/.test(hex.slice(i, i + 6))) return `s${hex.slice(i, i + 6)}`;
  return `s0${hex.slice(0, 5)}`;
}

/** The tag a key carries (any story's), or null. */
export const tagOf = (key: string): string | null => TAG_AT_END.exec(key)?.[1] ?? null;
export const carriesTag = (key: string): boolean => TAG_AT_END.test(key);

/** A key without the tag it carries (any story's). */
export function untagged(key: string): string {
  let k = key;
  while (TAG_AT_END.test(k)) k = k.replace(TAG_AT_END, '');
  return k;
}

/**
 * A key under a tag: the key, then the tag, always last. A member's number stays before the tag ("robber-2-sab12cd"),
 * so code that numbers the members of one person still reads it. A key too long for the tag is cut and carries three
 * hex of its own hash, so two long keys stay two; one that already ends in the tag is itself (asked twice, the same
 * key); another story's tag never rides along. A string that is no cast key is left as it is: it names nothing, as
 * before.
 */
export function tagged(tag: string, key: string): string {
  if (!KEY_SHAPE.test(key) || key.endsWith(`-${tag}`)) return key;
  const plain = untagged(key);
  const numbered = /^(.+)-(\d{1,2})$/.exec(plain);
  let stem = numbered ? numbered[1]! : plain;
  const number = numbered ? `-${numbered[2]}` : '';
  // Room is always kept for a one-digit member number, so a first member and its second share their words.
  const room = KEY_MAX - (tag.length + 1) - Math.max(2, number.length);
  if (stem.length > room) stem = `${stem.slice(0, room - 4).replace(/-+$/, '')}-${createHash('sha256').update(stem).digest('hex').slice(0, 3)}`;
  return `${stem}${number}-${tag}`;
}

/**
 * A key as this story files it. A story that keeps its own drawings: under its tag. A story from before the tags: as it
 * is, but for a key that carries a tag, which is another story's row and is asked for under the key without it. No
 * story keys (the switch is off, or a caller that has none): as it is.
 */
export function ownKey(keys: StoryKeys | null | undefined, key: string): string {
  if (!keys) return key;
  if (keys.guarded) return tagged(keys.tag, key);
  return KEY_SHAPE.test(key) && carriesTag(key) ? untagged(key) : key;
}

/** A story's own key without its tag (the words and the member number code reads); any other key as it is. */
export function bareKey(keys: StoryKeys | null | undefined, key: string): string {
  return keys?.guarded && key.endsWith(`-${keys.tag}`) ? key.slice(0, -(keys.tag.length + 1)) : key;
}

/** Whether a row of this key is one the story may see: its own tag's, or (before the tags) one that carries none. */
export function ownsKey(keys: StoryKeys | null | undefined, key: string): boolean {
  if (!keys) return true;
  return keys.guarded ? key.endsWith(`-${keys.tag}`) : !carriesTag(key);
}

/** A member's key: the person's own words and this number, under the story's tag where it has one. */
export function numberedKey(keys: StoryKeys | null | undefined, key: string, n: number): string {
  return ownKey(keys, `${bareKey(keys, key).replace(/-\d+$/, '')}-${n}`);
}

/**
 * A key made from another one (a place's picture without its vehicle, a place as the story left it): made from the
 * first's own words, and filed under the tag the first carries. Without this the tag would sit in the middle of the new
 * key, and the new picture would be nobody's: unseen by its own story's next render, and seen by every other story.
 */
export function derivedKey(key: string, make: (plain: string) => string): string {
  const tag = tagOf(key);
  return tag ? tagged(tag, make(untagged(key))) : make(key);
}

/**
 * The library as one story sees it: only its own rows, and whose they are (`keys`), so everything that reads the index
 * knows how the story's keys are made. Without story keys: the library as it is.
 */
export function ownCast(keys: StoryKeys | null | undefined, cast: CastIndex): CastIndex {
  if (!keys) return cast;
  const mine = <T extends { key: string }>(list: readonly T[]): T[] => list.filter((x) => ownsKey(keys, x.key));
  const asked = cast.asked?.filter((x) => ownsKey(keys, x.key.split('/')[0]!)) ?? [];
  return { characters: mine(cast.characters), props: mine(cast.props), sets: mine(cast.sets), ...(asked.length ? { asked } : {}), keys };
}

/** How many rows of an index carry a tag (for a story from before the tags: other stories' rows, left alone). */
export const taggedRows = (cast: CastIndex): number => [...cast.characters, ...cast.props, ...cast.sets].filter((x) => carriesTag(x.key)).length;

/** How many drawings an index holds: each person, each of their poses, each thing and each place. */
export const heldDrawings = (cast: CastIndex): number => cast.characters.reduce((n, c) => n + 1 + c.poses.length, 0) + cast.props.length + cast.sets.length;

/** A person of a plan under the story's own key (and their group's); the same object where nothing changes. */
export function ownPerson<T extends Pick<CastPlanCharacter, 'key'> & { group?: string | null }>(keys: StoryKeys | null | undefined, c: T): T {
  if (!keys) return c;
  const key = ownKey(keys, c.key);
  const group = c.group ? ownGroup(keys, c.group) : c.group;
  return key === c.key && group === c.group ? c : { ...c, key, group };
}

/** A group id under the story's own key: a group key, or "pair:" and the key of the person it is a second of. */
function ownGroup(keys: StoryKeys, group: string): string {
  const at = group.indexOf(':');
  return at < 0 ? ownKey(keys, group) : `${group.slice(0, at + 1)}${ownKey(keys, group.slice(at + 1))}`;
}

/**
 * A cast plan under the story's own keys (a plan kept before the story had them is taken over, never read as it was).
 */
export function ownPlan(keys: StoryKeys | null | undefined, plan: CastPlan): CastPlan {
  if (!keys) return plan;
  const item = <T extends { key: string }>(x: T): T => (ownKey(keys, x.key) === x.key ? x : { ...x, key: ownKey(keys, x.key) });
  return {
    ...plan,
    characters: plan.characters.map((c) => ownPerson(keys, c)),
    ...(plan.unseen ? { unseen: plan.unseen.map((u) => ({ ...u, characters: u.characters.map((k) => ownKey(keys, k)) })) } : {}),
    props: plan.props.map(item),
    sets: plan.sets.map((s) => {
      const own = item(s);
      return own.after ? { ...own, after: { ...own.after, of: ownKey(keys, own.after.of) } } : own;
    }),
  };
}

/** A library item a scene needs, under the story's own key; the same object where nothing changes. */
export function ownNeed<T extends CastNeed | null | undefined>(keys: StoryKeys | null | undefined, need: T): T {
  if (!keys || !need) return need;
  if (need.kind === 'pose') {
    const character = ownKey(keys, need.character);
    return character === need.character ? need : ({ ...need, key: `${character}/${need.pose}`, character } as T);
  }
  const key = ownKey(keys, need.key);
  if (key === need.key) return need;
  if (need.kind === 'set' && need.spec.after) return { ...need, key, spec: { ...need.spec, key, after: { ...need.spec.after, of: ownKey(keys, need.spec.after.of) } } } as T;
  return { ...need, key, spec: { ...need.spec, key } } as T;
}

/** A library sprite's path under the story's own key; any other path as it is. */
export function ownPath(keys: StoryKeys | null | undefined, path: string): string {
  const need = keys ? needOfPath(path) : null;
  if (!need) return path;
  if (need.kind === 'set') return spritePath.set(ownKey(keys, need.key));
  if (need.kind === 'prop') return spritePath.prop(ownKey(keys, need.key));
  if (need.kind === 'character') return spritePath.base(ownKey(keys, need.key));
  const [character, pose] = need.key.split('/') as [string, string];
  return `cast/characters/${ownKey(keys, character)}/${pose}.png`;
}

/** A staged scene as the choreographer answered it, every key it names the story's own. */
export function ownScene(keys: StoryKeys | null | undefined, scene: SceneOutput): SceneOutput {
  if (!keys) return scene;
  let changed = false;
  const own = (key: string) => {
    const k = ownKey(keys, key);
    if (k !== key) changed = true;
    return k;
  };
  const next: SceneOutput = { ...scene, set: scene.set === null ? null : own(scene.set), actors: scene.actors.map((a) => ({ ...a, character: own(a.character) })), props: scene.props.map((p) => ({ ...p, prop: own(p.prop) })) };
  return changed ? next : scene;
}

/** The new cast a staging answer asks for, every key the story's own. */
export function ownNewCast(keys: StoryKeys | null | undefined, cast: ChoreographyOutput['newCast']): ChoreographyOutput['newCast'] {
  if (!keys) return cast;
  let changed = false;
  const own = (key: string) => {
    const k = ownKey(keys, key);
    if (k !== key) changed = true;
    return k;
  };
  const next: ChoreographyOutput['newCast'] = {
    characters: cast.characters.map((c) => ({ ...c, key: own(c.key) })),
    poses: cast.poses.map((p) => ({ ...p, character: own(p.character) })),
    props: cast.props.map((p) => ({ ...p, key: own(p.key) })),
    sets: cast.sets.map((s) => ({ ...s, key: own(s.key) })),
  };
  return changed ? next : cast;
}

/**
 * A choreographer's answer with every key the story's own, before anything is looked up by it: an answer from any call
 * (the first staging, the batch service, the director's round, a fixes round, one read back after a resume) that names
 * a person, a place or a thing by its plain key means the story's own. The same object where nothing changes.
 */
export function ownAnswer<T extends ChoreographyOutput | null>(keys: StoryKeys | null | undefined, out: T): T {
  if (!keys || !out) return out;
  const scenes = out.scenes.map((s) => ownScene(keys, s));
  const newCast = ownNewCast(keys, out.newCast);
  return newCast === out.newCast && scenes.every((s, i) => s === out.scenes[i]) ? out : ({ ...out, scenes, newCast } as T);
}

/**
 * The note of a scene one of whose pictures was asked under a key that is not the story's own (the 'cast-keys' check
 * counts them).
 */
export const REDIRECTED_NOTE = "is not one of this story's own keys: filed under";

/**
 * The last look at what the plan made (KI-895): any library sprite a scene names under a key that is not the story's
 * own, and any need of it, goes under the story's own key, and `moved` is told (the key as asked → the key it is
 * filed under). Everything that makes a key already makes it the story's own, so this moves nothing; it is here so that a key
 * made somewhere new can never reach another story's row. The same value where nothing changes.
 */
export function ownSprites<T>(keys: StoryKeys | null | undefined, value: T, moved: Map<string, string>): T {
  if (!keys) return value;
  if (typeof value === 'string') {
    const own = ownPath(keys, value);
    if (own !== value) moved.set(needOfPath(value)!.key.split('/')[0]!, needOfPath(own)!.key.split('/')[0]!);
    return own as T;
  }
  if (Array.isArray(value)) {
    const next = value.map((x) => ownSprites(keys, x as unknown, moved));
    return next.every((x, i) => x === value[i]) ? value : (next as T);
  }
  if (value && typeof value === 'object') {
    let changed = false;
    const next: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(value)) {
      next[k] = ownSprites(keys, x as unknown, moved);
      if (next[k] !== x) changed = true;
    }
    return changed ? (next as T) : value;
  }
  return value;
}

// ── Which stories keep their own drawings ───────────────────────────────────

export const CAST_KEYS_CHECK = 'cast-keys';
/** What one finished render of a story recorded of its keys (guardOfReport); null: nothing. */
export type StoryRecord = 'guarded' | 'legacy' | null;
/** How the check's line starts for a story from before the tags: the record a later render reads (guardOfReport). */
const PLAIN_KEYS = 'plain keys as before';

/**
 * What a finished render's report says of its story's keys: 'guarded' (it filed them under the story's tag), 'legacy'
 * (plain keys), or null where it has no such record (a render from before the tags, or one made with the switch off).
 */
export function guardOfReport(report: unknown): StoryRecord {
  const checks = (report as { checks?: unknown } | null)?.checks;
  if (!Array.isArray(checks)) return null;
  const check = checks.find((c): c is { name: string; detail?: unknown } => !!c && typeof c === 'object' && (c as { name?: unknown }).name === CAST_KEYS_CHECK);
  if (!check) return null;
  return typeof check.detail === 'string' && check.detail.startsWith(PLAIN_KEYS) ? 'legacy' : 'guarded';
}

/**
 * Whose keys a story's are, the same on every render, retry and resume of it. A sample render, and a story made before
 * the tags, keep plain keys: its drawings are in the library under them (a kept cast plan without the mark, or a
 * finished render that recorded no tag). A story that ever filed under its tag (its kept plan is marked, or a finished
 * render recorded it) keeps doing so, whatever was made in between with the switch off. Every other story is new: it
 * files under its tag from its first render.
 */
export function decideStoryKeys(a: { projectId: string; sample: boolean; kept: { guard?: string | undefined } | null; records: readonly StoryRecord[] }): StoryKeys {
  const tag = storyTag(a.projectId);
  if (a.sample) return { tag, guarded: false };
  if (a.kept?.guard || a.records.includes('guarded')) return { tag, guarded: true };
  return { tag, guarded: !a.kept && !a.records.length };
}

/**
 * Whether a story is a new one (KI-978): it files its drawings under its own tag. Never a sample, never a story from
 * before the tags, and none while the switch is off (no keys).
 */
export const isNewStory = (keys: StoryKeys | null | undefined): boolean => keys?.guarded ?? false;

/**
 * The render's 'cast-keys' line (information). A story that keeps its own drawings: how many it held under its tag when
 * the render started, how many this render made under it, and the keys that were asked under another key and moved
 * (none is the aim: each one is a place in the code that made a plain key). A story from before the tags: that its keys
 * are plain as before, and how many rows of other stories it left alone.
 */
export function castKeysCheck(a: { keys: StoryKeys; held: number; filed: number; redirected: readonly string[]; others: number }): AnimationCheck {
  if (!a.keys.guarded) return { name: CAST_KEYS_CHECK, ok: true, detail: `${PLAIN_KEYS}; ${a.others} tagged rows of other stories left alone` };
  const moved = [...new Set(a.redirected)];
  return {
    name: CAST_KEYS_CHECK,
    ok: moved.length === 0,
    detail: `the story's drawings are its own (tag ${a.keys.tag}): ${a.held} held under it when the render started, ${a.filed} made under it in this render, ${moved.length} redirected${moved.length ? ` (${moved.slice(0, 12).join(', ')}${moved.length > 12 ? ', …' : ''})` : ''}`,
  };
}

/**
 * The keys a render's planned scenes say were moved under the story's own (REDIRECTED_NOTE), as their notes name them.
 */
export function redirectedIn(scenes: readonly { notes: readonly string[] }[]): string[] {
  const out: string[] = [];
  for (const s of scenes) for (const n of s.notes) if (n.includes(REDIRECTED_NOTE)) out.push(/^"([^"]+)"/.exec(n)?.[1] ?? n);
  return out;
}
