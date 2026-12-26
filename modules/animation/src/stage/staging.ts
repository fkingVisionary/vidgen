import { ANIMATION_STAGING_CHECKS, type AnimationCheck, type AnimationStagingCheck, type ChannelStyleGuideContent, type NarratorBox, type RenderStageParams, type StageActor } from '@docengine/core';
import { mayMend } from '@docengine/providers';
import { z } from 'zod';
import { SceneWithSoundOutput, sfxOf } from '../sfx/prompt.ts';
import { apartReason, peopleOver } from './apart.ts';
import { stagingRules, visualPolicy, type StagingRules } from '../visual-policy.ts';
import { captionHits, captionsReason } from './captions.ts';
import { flies, flightSpans } from './flight.ts';
import { UNDER_FLOOR, floorUnder, restsInPicture, surfacesAt } from './floors.ts';
import type { SpriteAspect } from './motion.ts';
import { addsPeople, castKeysFor, choreographed, genericExtrasOf, type PlanGuide, type PlannedScene, type UnknownActor } from './plan.ts';
import { CHOREOGRAPHY_MENDING, ChoreographyOutput, SceneOutput } from './schemas.ts';
import type { LargeProps } from './scale.ts';
import { propIssues, type SetSurfaces, type Surface } from './surfaces.ts';
import { STAGED_ADULT } from './set-scale.ts';
import { needOfPath, type CastPlan, type ExtraPeople, type ShotInput } from './types.ts';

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
 * - cast (PILOT-FIX-6, KI-649): no actor of the shot's answer was dropped
 *   because its character is neither in the cast library nor a checked
 *   request. Story 1's third render staged its 45-second courtroom with
 *   judges, a clerk and a prosecutor under keys nobody had ("court-judge"):
 *   code dropped them, so a shot noted it and moved on, the look judge saw
 *   "the judges are missing", and the re-staging, told only that, invented
 *   the same keys again. The reason names the keys, the cast keys the shot may
 *   use, and the extra people the render may still add.
 * - captions (KI-739), where the channel's look burns captions over the
 *   picture: no prop, face or hands of the story under their band (captions.ts:
 *   the scene builder has already moved every prop it could; what is left is
 *   this rule's).
 * - apart (APART-1, KI-885): no two of the story's people stand over each
 *   other, as the viewer sees them frame by frame (apart.ts): the spacing
 *   moves no one where there is no room for them all, and story 1's eighth
 *   render came back with "lots of characters overlapping".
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

/**
 * How high a table top may stand above a set's floor line: MAX_TABLE_RISE where its people are drawn about as tall as
 * the staging's (STAGED_ADULT, 0.55 of the frame), less where they are drawn smaller (KI-694: on a wide set a person
 * is a seventh of the frame, and a shelf a third of the frame over the floor is two people up).
 */
export const tableRiseOf = (s: Pick<SetSurfaces, 'stand'>): number => MAX_TABLE_RISE * Math.min(1, (s.stand?.person ?? STAGED_ADULT) / STAGED_ADULT);

/**
 * A set's surfaces with only the floor and the table tops (SW-031): the clog on the window ledge never again. Where the
 * set says where its people stand (KI-694), a surface under their feet line is on another floor (a building drawn cut
 * open), and the rise is to their scale. Where it names its other floors (KI-781), a table top is kept on whichever
 * floor it stands on, within the rise of that floor's people. What else the reading holds is kept: dropping it (KI-780)
 * lost the vehicles painted in a set whenever one of its surfaces was left out, and people were stood in front of them
 * again.
 */
export function groundedSurfaces(s: SetSurfaces | null): SetSurfaces | null {
  if (!s) return s;
  const rise = tableRiseOf(s);
  const onItsFloor = (x: Surface) => {
    const i = floorUnder(x, s);
    const floor = i === null ? null : i < 0 ? s.stand! : s.floors![i]!;
    return !!floor && x.y >= floor.y - tableRiseOf({ stand: floor });
  };
  const keep = s.stand && s.floors?.length ? (x: Surface) => !NOT_GROUND.test(x.label) && onItsFloor(x) : (x: Surface) => !NOT_GROUND.test(x.label) && x.y >= s.floorY - rise && (!s.stand || x.y <= s.floorY + UNDER_FLOOR);
  const surfaces = s.surfaces.filter(keep);
  return surfaces.length === s.surfaces.length ? s : { ...s, surfaces };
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
for (const answer of [WithoutPops, WithSoundWithoutPops]) mayMend(answer, CHOREOGRAPHY_MENDING);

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
  /** The cast check (KI-649): the actors its answer lost, each with the key it was given (what the checks count). */
  dropped?: readonly UnknownActor[];
}

/**
 * What the cast check tells the choreographer instead of a key nobody has (KI-649): the cast keys a shot may give its
 * actors (castKeysFor) and, where the choreographer may add people (SW-031), how many the render may add and how many
 * of them are left (null: nobody may be added).
 */
export interface CastHelp {
  keys: (shotKey: string) => readonly string[];
  extras: { limit: number; left: number } | null;
}

/**
 * Why a shot breaks the cast check (KI-649, KI-793), the fix it is sent back with: which actors were dropped and the
 * keys they were given (a key nobody has, or a character of the cast that plays none of the shot's people), the cast
 * keys the shot may use instead and (where the choreographer may add people) that it may ask newCast for one generic
 * person the shot needs, with how many of the render's extra people are left. What an actor's character may be is the
 * system prompt's (KNOWN_CAST_RULE, OWN_SHOTS_RULE), not repeated here: the reason stays short enough to reach a later
 * render whole when the Judge sends it back (its fixes are cut at 500 characters). What is wrong comes before the last
 * ": " (the Judge's card names it), the fix after it.
 */
export function castReason(dropped: readonly UnknownActor[], keys: readonly string[], extras: CastHelp['extras']): string {
  const unknown = dropped.filter((d) => !d.plays);
  const strangers = dropped.filter((d) => d.plays);
  const given = [...new Set(unknown.map((d) => d.character))].map((k) => `"${k}"`).join(', ');
  const playing = [...new Map(strangers.map((d) => [d.character, `"${d.character}" plays ${d.plays!.join(', ')}`])).values()].join(', ');
  const wrong = [...(unknown.length ? [`no character ${given} in the cast`] : []), ...(strangers.length ? [`${playing}, none of this shot's people`] : [])].join('; ');
  const who = dropped.map((d) => `"${d.actor}"`).join(', ');
  const ask = extras && extras.left > 0 ? `ask newCast.characters for one generic person the shot needs, under the key its actor uses (subjectKey null, basis GENERIC; ${extras.left} of the render's ${extras.limit} extra people left)` : null;
  const use = keys.length ? `give each of them a key of the cast this shot may use (${keys.join(', ')})${ask ? `, or ${ask}` : extras ? ` (none of the render's ${extras.limit} extra people is left to ask for)` : ''}` : (ask ?? 'stage the shot with the cast it has');
  return `${dropped.length} actor(s) dropped (${who}): ${wrong}: ${use}`;
}

/** Scene id → the actors its answer lost for a character nobody has (the planned scenes' unknownCast, KI-649). */
export function unknownCastOf(planned: readonly Pick<PlannedScene, 'id' | 'unknownCast'>[]): Map<string, readonly UnknownActor[]> {
  return new Map(planned.filter((x) => x.unknownCast?.length).map((x) => [x.id, x.unknownCast!] as const));
}

/**
 * What the cast check offers a render's shots instead of a key nobody has (KI-649): the cast keys each may use
 * (castKeysFor, never a person the render could not draw: `missing`) and, where the choreographer may add people
 * (SW-031), how many of the render's extra people are left (every one it added so far counts, whichever staging
 * added it).
 */
export function castHelpOf(a: { shots: readonly ShotInput[]; plan: CastPlan | null; extras: ExtraPeople; missing: readonly { kind: string; key: string }[]; guide: PlanGuide }): CastHelp {
  const gone = new Set(a.missing.filter((m) => m.kind === 'character').map((m) => m.key));
  const v = visualPolicy(a.guide.profile);
  return {
    keys: (shotKey) => castKeysFor(a.shots.find((s) => s.key === shotKey), a.plan, a.extras.added, gone, v),
    extras: addsPeople(a.guide) ? { limit: a.extras.limit, left: Math.max(0, a.extras.limit - genericExtrasOf(a.extras.added).length) } : null,
  };
}

/**
 * The look round's re-staging items with the cast check's reasons for their shots added (KI-649): story 1's look judge
 * saw only that "the judges are missing", and the re-staging, told only that, invented the same keys again. A shot the
 * look passed is not re-staged for it here (the precheck re-staged it already; what is left fails the render's checks).
 */
export function withCastFixes<T extends { shotKey?: string | null; issues: readonly string[] }>(failing: readonly T[], problems: readonly StagingProblem[]): T[] {
  const fixes = stagingFixes(problems.filter((p) => p.check === 'cast'));
  return failing.map((f) => (f.shotKey && fixes.has(f.shotKey) ? { ...f, issues: [...f.issues, ...fixes.get(f.shotKey)!] } : f));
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

/** The share of a scene some stretch of time covers ([from, to) ms each, overlaps counted once). */
function covered(stretches: readonly (readonly [number, number])[], sceneMs: number): number {
  if (sceneMs <= 0) return 0;
  const spans = stretches
    .map(([s, e]) => [Math.max(0, s), Math.min(sceneMs, e)] as const)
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

/** An actor's time on screen: from its entrance to its exit (or the scene's end). */
const onScreen = (a: Pick<StageActor, 'enter' | 'exit'>, sceneMs: number) => [a.enter.atMs, a.exit?.atMs ?? sceneMs] as const;

/** The share of a scene some actor is on screen for: from its entrance to its exit (or the scene's end). */
export function peopleShare(actors: readonly Pick<StageActor, 'enter' | 'exit'>[], sceneMs: number): number {
  return covered(actors.map((a) => onScreen(a, sceneMs)), sceneMs);
}

/**
 * The share of a scene the story's people are in the picture for, as the people rule counts it: on stage (peopleShare),
 * or aboard an aircraft code has placed in flight, while the camera shows it (KI-802: a shot of the helicopter crossing
 * the sky is a shot of the people in it, and nobody stands on the ground to watch a crime done in secret).
 */
export function presentShare(p: Pick<RenderStageParams, 'actors' | 'props'> & Partial<Pick<RenderStageParams, 'camera'>>, sceneMs: number): number {
  return covered([...p.actors.map((a) => onScreen(a, sceneMs)), ...p.props.filter((x) => flies(x) && x.flight).flatMap((x) => flightSpans(x, sceneMs, p.camera?.keys))], sceneMs);
}

const WORDS_IN = (text: string) => /[\p{L}\p{N}]/u.test(text);

/**
 * The staging rules on a render's scenes as built (before anything is rendered), per shot. `answered` is each shot's
 * scene as the choreographer answered it (a pop there is a fault of the answer even though code drops it); `caught`
 * is what the prop precheck had to take out because it could not be grounded; `unknown` is, by scene id, the actors
 * its answer lost for a character nobody has (the planned scene's unknownCast: a fault of the answer as its pops are).
 * Only shots the choreographer stages are checked (a map, a chart or a sourced picture is not a scene with people).
 */
export function stagingProblems(a: {
  rules: StagingRules;
  scenes: readonly CheckedScene[];
  shots: readonly ShotInput[];
  answered?: ReadonlyMap<string, { pops?: readonly { text: string }[] }>;
  caught?: readonly { id: string; shotKey: string | null; notes: readonly string[] }[];
  /** Background path → its surfaces as the props are grounded on them (each scene's on its own floor, KI-781). */
  surfaces?: ReadonlyMap<string, SetSurfaces | null>;
  /** The large objects (PILOT-FIX-5a): grounded only with every key on the floor (never on a table, carried or flying). */
  large?: LargeProps;
  /** Scene id → the actors its answer dropped for want of a character (PILOT-FIX-6, KI-649). */
  unknown?: ReadonlyMap<string, readonly UnknownActor[]>;
  /** What the cast check's reason offers instead (absent: no keys named, nobody may be added). */
  cast?: CastHelp;
  /** The band the channel's captions are burned over (KI-739); absent or null: the captions rule is not the channel's. */
  band?: NarratorBox | null;
  /** A sprite's width against its height (the captions rule measures the drawings by it). */
  aspect?: SpriteAspect;
  /** Scene id → what the build did with the flights the scene was staged with (KI-802): the people rule's reason says where none could be flown. */
  flights?: ReadonlyMap<string, { grounded: number; left: number }> | undefined;
}): StagingProblem[] {
  const out: StagingProblem[] = [];
  const staged = new Set(a.shots.filter(choreographed).map((s) => s.key));
  for (const scene of a.scenes) {
    if (scene.template !== 'stage' || !scene.shotKey || !staged.has(scene.shotKey)) continue;
    const p = scene.params as RenderStageParams;
    const sceneMs = scene.endMs - scene.startMs;
    const base = { sceneId: scene.id, shotKey: scene.shotKey };
    if (a.rules.people) {
      const share = presentShare(p, sceneMs);
      if (share < PEOPLE_MIN_SHARE) {
        // An aircraft staged to fly where none can (a room, a set with no open sky, or with the aircraft painted in) was
        // stood on the ground or left out: the same flight staged again would be again (KI-802).
        const lost = a.flights?.get(scene.id);
        const unflown = lost && (lost.left || lost.grounded) ? ` Nothing can be flown in this shot's set (it shows no open sky an aircraft can fly in, or has the aircraft painted in): do not stage a flight here again, stage the story's people on the ground.` : '';
        out.push({
          ...base,
          check: 'people',
          reason: `${p.actors.length ? `people are on screen for only ${round1(share * sceneMs)} s` : 'nobody is on screen'} of its ${round1(sceneMs)} s: stage the story's people in it for most of the shot, doing what the narration says (an absence through onlookers at what is missing, a legend through a teller and listeners, a record through the event it tells of, by the story's own people where it happened)${unflown}`,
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
      // On the floor of the set its people stand on (KI-781): a prop down in the basement is on its floor there. Or
      // on another floor of the same picture (KI-803): the place's own vehicle stands on the roof in the shot of the
      // yard below it, where the builder keeps it (the same rule, so a prop it keeps is never sent back for staging).
      const where = surfacesAt(a.surfaces, p.set);
      const full = a.surfaces?.get(p.set.background ?? '');
      const floating = propIssues(p, where, undefined, true, a.large).filter((i) => i.kind === 'floats' && !p.props.some((x) => x.id === i.prop && restsInPicture(p, x, where, full, undefined, a.large)));
      const left = (a.caught ?? []).filter((c) => c.id === scene.id).flatMap((c) => c.notes.filter((n) => /left out/.test(n)));
      if (floating.length || left.length) {
        out.push({ ...base, check: 'props-grounded', reason: `${[...floating.map((i) => `prop ${i.prop}: ${i.why}`), ...left].join('; ')}: a prop rests on the floor or a table top (placement "rests"), or is held by a character (a pose), never on a wall, a window sill or a shelf, never in the air` });
      }
    }
    const dropped = a.unknown?.get(scene.id) ?? [];
    if (dropped.length) out.push({ ...base, check: 'cast', reason: castReason(dropped, a.cast?.keys(scene.shotKey) ?? [], a.cast?.extras ?? null), dropped });
    if (a.band) {
      const hits = captionHits(p, sceneMs, a.band, { ...(a.aspect ? { aspect: a.aspect } : {}), ...(a.large ? { large: a.large.sprites } : {}) });
      if (hits.length) out.push({ ...base, check: 'captions', reason: captionsReason(hits, p, a.band) });
    }
    // Measured by the drawings' own shapes (APART-1): without them, a standing figure's.
    const over = peopleOver(p, sceneMs, a.aspect ? { aspect: a.aspect } : {});
    if (over.length) out.push({ ...base, check: 'apart', reason: apartReason(over, p) });
  }
  return out;
}

/** The re-staging fixes of the shots that break a rule: each shot's reasons, in check order. */
export function stagingFixes(problems: readonly StagingProblem[]): Map<string, string[]> {
  const fixes = new Map<string, string[]>();
  for (const name of STAGING_CHECKS) for (const p of problems.filter((x) => x.check === name)) fixes.set(p.shotKey, [...(fixes.get(p.shotKey) ?? []), `${name.toUpperCase()}: ${p.reason}`]);
  return fixes;
}

/**
 * The second re-staging round's lead for a shot the first round re-staged and that still breaks a rule (JUDGE-1,
 * KI-882): the choreographer stages a shot again from its brief, not from its last answer, so it is told that the
 * staging it gave last time broke the rule below, to stage it another way.
 */
export const STILL_BROKEN_NOTE = 'STILL BROKEN: this shot was staged again once for the rule(s) below and the new staging still breaks them: stage it another way this time (other people of the story in it, other places in the set, other moves), still showing what the narration says';

/**
 * The second round's fixes (JUDGE-1, KI-882): what still breaks a rule after the first round, each shot's reasons in
 * check order, led by STILL_BROKEN_NOTE where the first round had re-staged it. The owner, on story 1's seventh render:
 * "check fails after the render for empty scenes etc etc surely we can run a judge pass before and after the render".
 */
/**
 * What a re-staging can mend (KI-891): every problem but the people rule's on a map shot, whose people are left off the
 * map however it is staged (MAP-2, off-map.ts), and which the narrator presents instead (bareMaps). Story 1's ninth
 * render sent its two map shots back to the choreographer twice for it, and the scene builder left both with nobody
 * again each time. `maps`: buildScenes' scenes shown on a map, by id. With the shot keys of those left as they are.
 */
export function mendable(problems: readonly StagingProblem[], maps: ReadonlySet<string> | null | undefined): { restage: StagingProblem[]; maps: string[] } {
  const onMap = (p: StagingProblem) => p.check === 'people' && !!maps?.has(p.sceneId);
  return { restage: problems.filter((p) => !onMap(p)), maps: [...new Set(problems.filter(onMap).map((p) => p.shotKey))] };
}

/**
 * KI-896: the problems that count against a shot's staging at the end of its render. Not the people rule of a map
 * shot, which no staging can mend (KI-891), nor of a scene the narrator steps in large to present, which the people
 * check passes (KI-799, KI-882): both are staged as well as they can be. Counted, such a shot's staging was never kept
 * for the story's next render, which paid to stage it again every time and could not clear the rule either.
 */
export function stagingFaults(problems: readonly StagingProblem[], o: { maps?: ReadonlySet<string> | null; presented?: ReadonlySet<string> | null }): StagingProblem[] {
  return mendable(problems, o.maps).restage.filter((p) => !(p.check === 'people' && !!o.presented?.has(p.sceneId)));
}

/** The note for map shots not staged again for the people rule (KI-891). */
export const mapsKeptNote = (shots: readonly string[]): string =>
  `${shots.length} map shot(s) not staged again for the people rule (${shots.join(', ')}): people are left off a map (MAP-2), so no staging can put them on it; the narrator presents a map with nobody on it (KI-891)`;

export function againFixes(problems: readonly StagingProblem[], before: ReadonlySet<string>): Map<string, string[]> {
  const fixes = stagingFixes(problems);
  for (const [k, f] of fixes) if (before.has(k)) fixes.set(k, [STILL_BROKEN_NOTE, ...f]);
  return fixes;
}

/** KI-982: how a later round's fixes name the notes a shot was staged by before it. */
export const EARLIER_NOTES = 'ALREADY ASKED OF THIS SHOT, still to be kept';

/**
 * KI-982 (LOOK-2), a new story: a later round's fixes with the notes each shot was staged by before it (`earlier`: the
 * ones the story was sent back with, and the director's), after the reasons it comes back for. The rule rounds told a
 * shot its broken rule alone: one the director had just had improved could lose what he asked for; and his own round
 * told it his notes alone, so it could lose what the owner had asked for.
 */
export function withEarlierNotes(
  fixes: ReadonlyMap<string, readonly string[]>,
  earlier: ReadonlyMap<string, readonly string[]>,
): Map<string, string[]> {
  return new Map(
    [...fixes].map(([key, reasons]) => {
      const notes = (earlier.get(key) ?? []).filter((n) => !reasons.includes(n));
      return [key, [...reasons, ...(notes.length ? [`${EARLIER_NOTES}: ${notes.join('; ')}`] : [])]] as const;
    }),
  );
}

/**
 * KI-982 (LOOK-2), a new story: the staging each of these shots has now, as it was answered, for the round that stages
 * them again (choreographyPrompt's `again`). `planned`: the scenes as planned, where there are some. A shot shown
 * simply staged is left out: what it was answered with is not what it has. A place the round's plan no longer lists
 * (`sets`: a place the answer named by its other picture's key, or one that could not be drawn) is named as the plan
 * has it, or not at all, so nothing is shown that the choreographer may not use.
 */
export function stagedNow(a: {
  shots: readonly string[];
  answered: ReadonlyMap<string, SceneOutput>;
  sets: ReadonlySet<string>;
  planned?: readonly Pick<PlannedScene, 'shotKey' | 'source' | 'params'>[];
}): Map<string, SceneOutput> {
  const out = new Map<string, SceneOutput>();
  for (const key of a.shots) {
    const scene = a.answered.get(key);
    const plan = a.planned?.find((x) => x.shotKey === key);
    if (!scene || (a.planned && plan?.source !== 'choreography')) continue;
    if (!scene.set || a.sets.has(scene.set)) {
      out.set(key, scene);
      continue;
    }
    const background = (plan?.params as Partial<RenderStageParams> | undefined)?.set?.background;
    const now = background ? needOfPath(background)?.key : undefined;
    out.set(key, { ...scene, set: now && a.sets.has(now) ? now : null });
  }
  return out;
}

/**
 * KI-982: the shots stagedNow shows without the place they were answered with. Each is told so (choreographyPrompt's
 * `again.placeless`): one told only to keep everything else would answer with no place too, and a shot that lost the
 * place it asked for keeps the staging it had (lostItsSet), so the call would have been paid for nothing.
 */
export function placesGone(
  answered: ReadonlyMap<string, Pick<SceneOutput, 'set'>>,
  now: ReadonlyMap<string, Pick<SceneOutput, 'set'>>,
): Set<string> {
  return new Set([...now].filter(([key, scene]) => !scene.set && answered.get(key)?.set).map(([key]) => key));
}

/**
 * The scenes a re-staging made worse (JUDGE-1, KI-882): those breaking more of the channel's rules after it than
 * before (`before`: scene id → the rules broken then). A round re-stages a shot from its brief, so a new answer can
 * mend one rule and break two: such a shot keeps the staging it had.
 */
export function brokenMore(before: ReadonlyMap<string, number>, after: readonly StagingProblem[]): Set<string> {
  return new Set([...rulesBroken(after)].filter(([id, n]) => n > (before.get(id) ?? 0)).map(([id]) => id));
}

/** Scene id → how many of the channel's rules it breaks. */
export function rulesBroken(problems: readonly StagingProblem[]): Map<string, number> {
  const n = new Map<string, number>();
  for (const p of problems) n.set(p.sceneId, (n.get(p.sceneId) ?? 0) + 1);
  return n;
}

/**
 * The render's checks for the channel's rules (none without them): each counted in checksPassed. The cast check is
 * every such channel's (an answer's keys are checked wherever there are staging rules) and says how many actors were
 * dropped as unknown cast: still, after the re-staging, or (`first`: the problems of the scenes as first built) on the
 * first staging, before the re-staging gave them a key of the cast.
 */
export function stagingChecks(rules: StagingRules | null, problems: readonly StagingProblem[], restaged: readonly string[], first: readonly StagingProblem[] = [], o: { captions?: boolean; presented?: ReadonlySet<string> } = {}): AnimationCheck[] {
  if (!rules) return [];
  const wanted: StagingCheckName[] = [...(rules.people ? ['people' as const] : []), ...(!rules.pops ? ['no-pops' as const] : []), ...(rules.grounded ? ['props-grounded' as const] : []), 'cast', ...(o.captions ? ['captions' as const] : []), 'apart'];
  const again = restaged.length ? ` (${restaged.join(', ')} re-staged before the render)` : '';
  const actors = (ps: readonly StagingProblem[]) => ps.reduce((n, p) => n + (p.dropped?.length ?? 1), 0);
  // An actor of the cast dropped from a shot it plays nobody of (KI-793) is counted apart from unknown cast.
  const strangers = (ps: readonly StagingProblem[]) => ps.reduce((n, p) => n + (p.dropped?.filter((d) => d.plays).length ?? 0), 0);
  const dropped = (ps: readonly StagingProblem[]) => {
    const out = strangers(ps);
    const unknown = actors(ps) - out;
    if (!out) return `${unknown} actor(s) dropped as unknown cast`;
    return unknown ? `${unknown} actor(s) dropped as unknown cast and ${out} as people of other shots` : `${out} actor(s) dropped as people of other shots`;
  };
  const before = first.filter((p) => p.check === 'cast');
  const ok: Record<StagingCheckName, string> = {
    people: `every staged shot shows people for most of it${o.presented?.size && problems.some((p) => p.check === 'people') ? ', or the narrator presents it' : ''}${again}`,
    'no-pops': `no words floating on the picture${again}`,
    'props-grounded': `every prop rests on the floor or a table, or is held${again}`,
    cast: before.length ? `every actor is a character of the cast (the first staging dropped ${dropped(before).replace(/ actor\(s\) dropped as /, ' actor(s) as ')} in ${before.map((p) => p.shotKey).join(', ')}; staged again with the cast's keys)` : `every actor is a character of the cast (none dropped as unknown cast)${again}`,
    captions: `no object, face or hands of the story under the burned captions${again}`,
    apart: `no two of the story's people stand over each other${again}`,
  };
  // A shot with nobody of the story in it that the narrator steps in large to present (KI-799) shows a person all
  // through: to a viewer it is not empty, so the people rule is not broken by it, and the check names it (JUDGE-1, KI-882).
  const presented = problems.filter((p) => p.check === 'people' && !!o.presented?.has(p.sceneId));
  const byHim = presented.length ? `; ${presented.map((p) => p.shotKey).join(', ')} ${presented.length === 1 ? 'shows' : 'show'} no one of the story for most of it, and the narrator steps in large to present ${presented.length === 1 ? 'it' : 'them'}` : '';
  return wanted.map((name) => {
    const failing = problems.filter((p) => p.check === name && !(name === 'people' && presented.includes(p)));
    const count = name === 'cast' ? `${dropped(failing)}; ` : '';
    const his = name === 'people' ? byHim : '';
    return { name, ok: failing.length === 0, detail: failing.length ? `${count}${failing.length} shot(s) still break it after the re-staging: ${failing.map((p) => `${p.shotKey} (${p.reason.split(':')[0]})`).join('; ')}${his}` : `${ok[name]}${his}` };
  });
}
