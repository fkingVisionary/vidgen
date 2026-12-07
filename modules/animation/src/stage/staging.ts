import { ANIMATION_STAGING_CHECKS, type AnimationCheck, type AnimationStagingCheck, type ChannelStyleGuideContent, type RenderStageParams, type StageActor } from '@docengine/core';
import { z } from 'zod';
import { SceneWithSoundOutput, sfxOf } from '../sfx/prompt.ts';
import { stagingRules, type StagingRules } from '../visual-policy.ts';
import { choreographed } from './plan.ts';
import { ChoreographyOutput, SceneOutput } from './schemas.ts';
import type { LargeProps } from './scale.ts';
import { propIssues, type SetSurfaces, type Surface } from './surfaces.ts';
import type { ShotInput } from './types.ts';

/**
 * The channel's staging rules (SW-031; the owner on the first sample: "mostly
 * empty images without characters or anything going on and also the floating
 * words"), applied where scenes are made and checked before anything is
 * rendered. Behind the channel gate (the profile's visual.staging): a channel
 * without one is staged, checked and rendered as it always was.
 *
 * - people: every story shot shows at least one person for most of it.
 * - no-pops: no floating words. The choreographer's answer schema has no pops
 *   field, the plan draws none from any answer (withOnScreenText "none"), and
 *   the check finds none on the scenes as built.
 * - props-grounded: a prop rests on the floor, the ground or a table top (the
 *   surfaces a set's picture is read for, without sills, ledges, shelves and
 *   anything high on a wall), or is held (a pose), or sits in a thought bubble.
 *
 * The checks run on the scenes as built, before the render: a shot that fails
 * one goes back to the choreographer once with the reasons (the re-staging
 * call, its runs and the render's ceiling, as the look judge's re-staging
 * uses them), and the render's checks list says what still fails after it,
 * counted in checksPassed: it never passes silently.
 */

/** The checks' names, as the render's report writes them (core's ANIMATION_STAGING_CHECKS, which the Judge reads). */
export type StagingCheckName = AnimationStagingCheck;
export const STAGING_CHECKS: readonly StagingCheckName[] = ANIMATION_STAGING_CHECKS;

/** "For most of the shot": at least this share of a scene has an actor on screen. */
export const PEOPLE_MIN_SHARE = 0.5;

/** The highest a table top may stand above the floor line (a share of the frame's height; a standing person is about 0.55). */
export const MAX_TABLE_RISE = 0.3;

/** A surface no prop rests on where props are grounded: part of a wall or a window, or a shelf above the floor. */
const NOT_GROUND = /\b(sills?|window\w*|ledges?|shel(f|ves)|mantel\w*|mantlepiece|walls?|roofs?|balcon\w*|beams?|rafters?|niches?|alcoves?|brackets?|racks?|hooks?|signs?|awnings?|eaves|gutters?|lintels?|cornices?)\b/i;

/** A set's surfaces with only the floor and the table tops (SW-031): the clog on the window ledge never again. */
export function groundedSurfaces(s: SetSurfaces | null): SetSurfaces | null {
  if (!s) return s;
  const keep = (x: Surface) => !NOT_GROUND.test(x.label) && x.y >= s.floorY - MAX_TABLE_RISE;
  const surfaces = s.surfaces.filter(keep);
  return surfaces.length === s.surfaces.length ? s : { floorY: s.floorY, surfaces };
}

/** Where props rest on the channel: every set's surfaces as read, or only the grounded ones (null map entries stay null). */
export function surfacesFor(surfaces: ReadonlyMap<string, SetSurfaces | null>, rules: StagingRules | null): ReadonlyMap<string, SetSurfaces | null> {
  if (!rules?.grounded) return surfaces;
  return new Map([...surfaces].map(([k, v]) => [k, groundedSurfaces(v)]));
}

// ── The answer schema ───────────────────────────────────────────────────────

const NewCast = ChoreographyOutput.shape.newCast;
const WithoutPops = z.object({ scenes: z.array(SceneOutput.omit({ pops: true })).max(60), newCast: NewCast }).strict();
const WithSoundWithoutPops = z.object({ scenes: z.array(SceneWithSoundOutput.omit({ pops: true })).max(60), newCast: NewCast }).strict();

/**
 * The schema a guide's choreographer answers in when its pops are off: the one it would get (with each scene's sound
 * where the channel has sound effects), without the pops field. Null: pops are not off, the guide's own schema stands.
 */
export function popFreeSchema(guide: Pick<ChannelStyleGuideContent, 'profile'>): typeof WithoutPops | typeof WithSoundWithoutPops | null {
  if (stagingRules(guide.profile)?.pops !== false) return null;
  return sfxOf(guide.profile) ? WithSoundWithoutPops : WithoutPops;
}

/** An answer given without pops, as every later step reads an answer: each scene with an empty pops list. */
export function withEmptyPops<T extends { scenes: readonly object[] }>(output: T): T & { scenes: (T['scenes'][number] & { pops: [] })[] } {
  return { ...output, scenes: output.scenes.map((s) => ({ ...s, pops: [] as [] })) } as T & { scenes: (T['scenes'][number] & { pops: [] })[] };
}

// ── The checks ──────────────────────────────────────────────────────────────

/** One shot that breaks a staging rule, and why (the re-staging fix it is sent back with). */
export interface StagingProblem {
  check: StagingCheckName;
  sceneId: string;
  shotKey: string;
  reason: string;
}

/** A scene as the checks read it: its shot, its length and its stage params (another template is not checked). */
export interface CheckedScene {
  id: string;
  shotKey: string | null;
  startMs: number;
  endMs: number;
  template: string;
  params: unknown;
}

const round1 = (ms: number) => (ms / 1000).toFixed(1);

/** The share of a scene some actor is on screen for: from its entrance to its exit (or the scene's end). */
export function peopleShare(actors: readonly Pick<StageActor, 'enter' | 'exit'>[], sceneMs: number): number {
  if (sceneMs <= 0) return 0;
  const spans = actors
    .map((a) => [Math.max(0, a.enter.atMs), Math.min(sceneMs, a.exit?.atMs ?? sceneMs)] as const)
    .filter(([s, e]) => e > s)
    .sort((a, b) => a[0] - b[0]);
  let on = 0;
  let end = -1;
  for (const [s, e] of spans) {
    if (e <= end) continue;
    on += e - Math.max(s, end);
    end = e;
  }
  return on / sceneMs;
}

const WORDS_IN = (text: string) => /[\p{L}\p{N}]/u.test(text);

/**
 * The staging rules on a render's scenes as built (before anything is rendered), per shot. `answered` is each shot's
 * scene as the choreographer answered it (a pop there is a fault of the answer even though code drops it); `caught`
 * is what the prop precheck had to take out because it could not be grounded. Only shots the choreographer stages
 * are checked (a map, a chart or a sourced picture is not a scene with people).
 */
export function stagingProblems(a: {
  rules: StagingRules;
  scenes: readonly CheckedScene[];
  shots: readonly ShotInput[];
  answered?: ReadonlyMap<string, { pops?: readonly { text: string }[] }>;
  caught?: readonly { id: string; shotKey: string | null; notes: readonly string[] }[];
  /** Background path → its surfaces as the props are grounded on them. */
  surfaces?: ReadonlyMap<string, SetSurfaces | null>;
  /** The large objects (PILOT-FIX-5a): grounded only with every key on the floor (never on a table, carried or flying). */
  large?: LargeProps;
}): StagingProblem[] {
  const out: StagingProblem[] = [];
  const staged = new Set(a.shots.filter(choreographed).map((s) => s.key));
  for (const scene of a.scenes) {
    if (scene.template !== 'stage' || !scene.shotKey || !staged.has(scene.shotKey)) continue;
    const p = scene.params as RenderStageParams;
    const sceneMs = scene.endMs - scene.startMs;
    const base = { sceneId: scene.id, shotKey: scene.shotKey };
    if (a.rules.people) {
      const share = peopleShare(p.actors, sceneMs);
      if (share < PEOPLE_MIN_SHARE) {
        out.push({
          ...base,
          check: 'people',
          reason: `${p.actors.length ? `people are on screen for only ${round1(share * sceneMs)} s` : 'nobody is on screen'} of its ${round1(sceneMs)} s: stage the story's people in it for most of the shot, doing what the narration says (an absence through onlookers at what is missing, a legend through a teller and listeners, a record through a clerk or a reader)`,
        });
      }
    }
    if (!a.rules.pops) {
      const asked = (a.answered?.get(scene.shotKey)?.pops ?? []).map((x) => x.text);
      const drawn = p.pops.map((x) => x.text);
      const words = [...new Set([...asked, ...drawn])].filter(WORDS_IN);
      const marks = [...new Set([...asked, ...drawn])].filter((t) => !WORDS_IN(t));
      if (words.length || marks.length) {
        out.push({ ...base, check: 'no-pops', reason: `floating text on the picture (${[...words, ...marks].map((t) => `"${t}"`).join(', ')}): the channel draws no words, no "?" and no "!" on the picture; tell it with what the people do` });
      }
    }
    if (a.rules.grounded) {
      const where = a.surfaces?.get(p.set.background ?? '') ?? null;
      const floating = propIssues(p, where, undefined, true, a.large).filter((i) => i.kind === 'floats');
      const left = (a.caught ?? []).filter((c) => c.id === scene.id).flatMap((c) => c.notes.filter((n) => /left out/.test(n)));
      if (floating.length || left.length) {
        out.push({ ...base, check: 'props-grounded', reason: `${[...floating.map((i) => `prop ${i.prop}: ${i.why}`), ...left].join('; ')}: a prop rests on the floor or a table top (placement "rests"), or is held by a character (a pose), never on a wall, a window sill or a shelf, never in the air` });
      }
    }
  }
  return out;
}

/** The re-staging fixes of the shots that break a rule: each shot's reasons, in check order. */
export function stagingFixes(problems: readonly StagingProblem[]): Map<string, string[]> {
  const fixes = new Map<string, string[]>();
  for (const name of STAGING_CHECKS) for (const p of problems.filter((x) => x.check === name)) fixes.set(p.shotKey, [...(fixes.get(p.shotKey) ?? []), `${name.toUpperCase()}: ${p.reason}`]);
  return fixes;
}

/** The render's checks for the channel's rules (none without them): each counted in checksPassed. */
export function stagingChecks(rules: StagingRules | null, problems: readonly StagingProblem[], restaged: readonly string[]): AnimationCheck[] {
  if (!rules) return [];
  const wanted: StagingCheckName[] = [...(rules.people ? ['people' as const] : []), ...(!rules.pops ? ['no-pops' as const] : []), ...(rules.grounded ? ['props-grounded' as const] : [])];
  const again = restaged.length ? ` (${restaged.join(', ')} re-staged before the render)` : '';
  const ok: Record<StagingCheckName, string> = {
    people: `every staged shot shows people for most of it${again}`,
    'no-pops': `no words floating on the picture${again}`,
    'props-grounded': `every prop rests on the floor or a table, or is held${again}`,
  };
  return wanted.map((name) => {
    const failing = problems.filter((p) => p.check === name);
    return { name, ok: failing.length === 0, detail: failing.length ? `${failing.length} shot(s) still break it after the re-staging: ${failing.map((p) => `${p.shotKey} (${p.reason.split(':')[0]})`).join('; ')}` : ok[name] };
  });
}
