import { RenderStageParams } from '@docengine/core';
import type { BuiltScenes } from './build.ts';
import { bareScenes, spritesOf } from './motion.ts';
import { placesOf, planScenes, stagedMap, type PlannedScene, type PlannedScenes } from './plan.ts';
import { isInsertCard } from './rules.ts';
import type { ChoreographyOutput } from './schemas.ts';
import { needOfPath, type PlanContext, type ShotInput } from './types.ts';

/**
 * Never blank (2026-12-07). The first live look test showed a shot as a blank
 * beige card with a small "Illustration" label: its set had failed the asset
 * QA, its background was dropped, and nothing replaced it. A blank card or a
 * placeholder must never reach a video; and where a channel's places change
 * with each story, neither must another shot's place.
 *
 * A render and the look bench both ask, once their scenes are built and
 * before anything is rendered, which shots cannot be shown.
 *
 * On every channel (free checks, which cannot fail a render that used to
 * show something real):
 * - a stage scene left with no set picture at all (and that is not an insert
 *   card holding its object): the blank card;
 * - a scene that would show a MOCK placeholder picture in a run whose image
 *   provider is real (a library item painted by an earlier mock run).
 *
 * Only where a shot must be shown in its OWN place (`ownPlaceOnly`: the
 * channel's anchors are style only, so its sets are each story's own and
 * there is no set of the channel's to fall back on):
 * - a shot whose own set could not be had, whatever the reason: it failed
 *   the asset QA after its bounded repaints (each told what the one before
 *   was rejected for), it was never checked, it was over the cost ceiling,
 *   or the provider failed. It is not quietly moved into another shot's place;
 * - an insert card whose object could not be had (the card would become
 *   another shot's place with its pops and no object).
 * Elsewhere (History & Economics) such a scene borrows the nearest scene's
 * set, or the channel's own set anchor, as it always did.
 *
 * In a run that is not a mock, any of them stops the run with every reason
 * (NeverBlankError); a mock run, whose pictures are placeholders anyway,
 * carries on and reports them. The one exception (PILOT-FIX-5a): a render
 * shows a staged map shot whose painted map set cannot be had as its plain
 * map template instead (PlainMap, below).
 */
export interface UnshowableShot {
  /** The scene's id. */
  id: string;
  shotKey: string | null;
  why: string;
}

/** A set the asset QA rejected in this run: how often it was painted and why each attempt failed. */
export interface RejectedSet {
  attempts: number;
  reasons: readonly string[];
}

const NOT_ELSEWHERE = "a shot is never shown in another shot's place";

export function unshowableShots(a: {
  /** The scenes as planned (each with the set it asked for, before any set is borrowed). */
  planned: readonly PlannedScene[];
  /** The scenes as they would be rendered. */
  built: Pick<BuiltScenes, 'final' | 'reports'>;
  /** A shot is shown in its own place or not at all: true where the channel's anchors are style only. */
  ownPlaceOnly: boolean;
  /** Set key → its rejection, for every set the asset QA rejected. */
  rejectedSets: ReadonlyMap<string, RejectedSet>;
  /** `kind:key` → why the item could not be had (for the message), for what is missing for any other reason. */
  missing?: ReadonlyMap<string, string>;
  /** Public-dir paths of MOCK placeholder pictures, when the run's image provider is real (else none). */
  mockPictures?: ReadonlySet<string>;
}): UnshowableShot[] {
  const out: UnshowableShot[] = [];
  const add = (id: string, shotKey: string | null | undefined, why: string) => {
    if (!out.some((x) => x.id === id && x.why === why)) out.push({ id, shotKey: shotKey ?? null, why });
  };
  const why = (kind: 'set' | 'prop', key: string) => a.missing?.get(`${kind}:${key}`) ?? 'no picture of it is in this run';
  for (const scene of a.ownPlaceOnly ? a.planned : []) {
    if (scene.template !== 'stage') continue;
    // The staging the scene is rendered with: its own, or the simple staging kept behind it when its actors were lost.
    const usedFallback = scene.source !== 'fallback' && !!scene.fallback && a.built.reports.find((r) => r.id === scene.id)?.source === 'fallback';
    const asked = RenderStageParams.safeParse(usedFallback ? scene.fallback!.params : scene.params);
    const shown = RenderStageParams.safeParse(a.built.final.find((x) => x.id === scene.id)?.params);
    if (!asked.success) continue;
    if (isInsertCard(asked.data)) {
      // The insert card: shown only as the card, holding every object it asked for.
      const have = new Set(shown.success && isInsertCard(shown.data) ? shown.data.props.map((x) => x.sprite) : []);
      const lost = asked.data.props.map((x) => x.sprite).filter((sprite) => !have.has(sprite));
      if (lost.length) {
        const keys = lost.map((sprite) => needOfPath(sprite)?.key ?? sprite);
        add(scene.id, scene.shotKey, `the object of its insert card (${keys.join(', ')}) could not be had (${[...new Set(keys.map((k) => why('prop', k)))].join('; ')}), and ${NOT_ELSEWHERE}`);
      }
      continue;
    }
    const bg = asked.data.set.background;
    const need = bg ? needOfPath(bg) : null;
    if (!bg || need?.kind !== 'set' || (shown.success && shown.data.set.background === bg)) continue;
    const rejected = a.rejectedSets.get(need.key);
    if (rejected) {
      const reasons = rejected.reasons.length ? rejected.reasons.slice(0, 6).join('; ') : 'no reason was recorded';
      add(scene.id, scene.shotKey, `its set ${need.key} failed the asset QA after ${rejected.attempts} attempt(s), each told what the one before was rejected for (${reasons})`);
    } else add(scene.id, scene.shotKey, `its set ${need.key} could not be had (${why('set', need.key)}), and ${NOT_ELSEWHERE}`);
  }
  const bare = new Set(bareScenes(a.built.final));
  for (const scene of a.built.final) {
    if (bare.has(scene.id) && !out.some((x) => x.id === scene.id)) add(scene.id, scene.shotKey, 'no set could be had for it and there was none to stand in: it would be a blank card');
    if (scene.template !== 'stage' || !a.mockPictures?.size) continue;
    const p = RenderStageParams.safeParse(scene.params);
    const mock = p.success ? spritesOf(p.data).filter((path) => a.mockPictures!.has(path)) : [];
    if (mock.length) add(scene.id, scene.shotKey, `it would show MOCK placeholder picture(s) painted by an earlier mock run (${mock.join(', ')}): retire them so they are painted for real`);
  }
  return out;
}

/** Shots that cannot be shown in a run that is not a mock: nothing was rendered. */
export class NeverBlankError extends Error {
  constructor(readonly shots: readonly UnshowableShot[]) {
    super(
      `${shots.length} shot(s) cannot be shown, so nothing was rendered (a blank card, a placeholder or another shot's place never reaches a video): ${shots.map((s) => `${s.shotKey ?? s.id}: ${s.why}`).join(' | ')}`,
    );
    this.name = 'NeverBlankError';
  }
}

/** Throws NeverBlankError when a run that is not a mock has a shot it cannot show. */
export function assertShowable(shots: readonly UnshowableShot[], run: { mock: boolean }): void {
  if (shots.length && !run.mock) throw new NeverBlankError(shots);
}

// ── A painted map set never stops a render (PILOT-FIX-5a) ───────────────────

/**
 * A map shot shown as its plain map. Where the channel stages its maps (stagesMaps: Say What?), a map shot is a scene
 * in a painted map set with its people; a map set that cannot be had (its painting failed the asset QA, and a map
 * picture is prone to lettering; or it was over the ceiling, or the provider failed) would make the shot unshowable
 * and stop the whole render after its staging and its cast were paid for. Such a shot is shown as the map template
 * instead, as story 1's third render drew it: the plain map of its places, with no people. So is a staged map that
 * cannot be shown for another reason (a MOCK placeholder in it, say): the map template needs none of its pictures.
 * Every other unshowable shot still stops the render. A render saves which shots it showed plain, so a resumed one
 * shows the same.
 */
export interface PlainMap {
  shotKey: string;
  /** Why its scene in the painted map set could not be shown (the never-blank reasons: the asset QA's, or what else). */
  why: string;
}

/** The staged maps among the shots a run cannot show, in shot order, each with why: those the map template can draw (they name their places). */
export function plainMapsOf(unshowable: readonly UnshowableShot[], shots: readonly ShotInput[]): PlainMap[] {
  const out: PlainMap[] = [];
  for (const shot of shots) {
    if (!stagedMap(shot) || !placesOf(shot).length) continue;
    const why = unshowable.filter((u) => u.shotKey === shot.key).map((u) => u.why);
    if (why.length) out.push({ shotKey: shot.key, why: why.join('; ') });
  }
  return out;
}

/** The shots a render shows plain: those it saved (a resumed render decides as the first attempt did), then any other found now. */
export const plainMapsDecided = (saved: readonly PlainMap[], now: readonly PlainMap[]): PlainMap[] => [...saved, ...now.filter((p) => !saved.some((s) => s.shotKey === p.shotKey))];

/** What a plain map's scene (and the render's cast plan) notes. */
export const plainMapNote = (p: PlainMap): string => `shown as the plain map (the map template) instead of its scene in the painted map set, which could not be shown: ${p.why}`;

/** The render's progress line for the maps it shows plain. */
export const plainMapsProgress = (shown: readonly PlainMap[]): string =>
  `Never blank: ${shown.length} map shot(s) shown as the plain map (the map template) instead of their scene in the painted map set, which could not be shown: ${shown.map((p) => `${p.shotKey}: ${p.why}`).join(' | ')}`;

/**
 * Never blank where the channel stages its maps (the render's step, PILOT-FIX-5a): the staged maps among the shots
 * it cannot show are shown plain, re-planned from the same answers, and never blank is asked again of the scenes as
 * they are now (what is still unshowable stops the render). The decision is saved through `decide`, a checkpoint
 * step: on a first attempt it saves and gives back the maps found now; on a resumed render it gives back the ones
 * saved then, so the same shots are shown plain whatever the cast has by then (a map found now as well is added).
 */
export async function showUnshowableMapsPlain(a: {
  ctx: PlanContext;
  outputs: readonly (ChoreographyOutput | null)[];
  planned: PlannedScenes;
  unshowable: UnshowableShot[];
  decide: (now: PlainMap[]) => Promise<readonly PlainMap[]>;
  /** Never blank of re-planned scenes, built with the shots as they now are. */
  recheck: (scenes: readonly PlannedScene[], shots: readonly ShotInput[]) => UnshowableShot[];
}): Promise<{ shots: readonly ShotInput[]; planned: PlannedScenes; unshowable: UnshowableShot[]; shown: PlainMap[] }> {
  const now = plainMapsOf(a.unshowable, a.ctx.shots);
  const plain = plainMapsDecided(await a.decide(now), now);
  if (!plain.length) return { shots: a.ctx.shots, planned: a.planned, unshowable: a.unshowable, shown: [] };
  const again = showMapsPlain(a.ctx, a.outputs, plain);
  return { shots: again.shots, planned: again.planned, unshowable: a.recheck(again.planned.scenes, again.shots), shown: again.shown };
}

/**
 * The scenes again with those map shots routed to the map template (`maps: true`): a pure re-plan from the same
 * choreography answers, every other scene as it was planned. `shown`: the maps that are now the map template (each
 * scene notes why); a shot the template cannot draw is staged as before, and is still unshowable.
 */
export function showMapsPlain(ctx: PlanContext, outputs: readonly (ChoreographyOutput | null)[], plain: readonly PlainMap[]): { shots: ShotInput[]; planned: PlannedScenes; shown: PlainMap[] } {
  const shots = ctx.shots.map((s) => (plain.some((p) => p.shotKey === s.key) ? { ...s, maps: true } : s));
  const again = planScenes({ ...ctx, shots }, outputs);
  const shown = plain.filter((p) => again.scenes.some((x) => x.shotKey === p.shotKey && x.template === 'map'));
  const scenes = again.scenes.map((x) => {
    const p = shown.find((m) => m.shotKey === x.shotKey);
    return p ? { ...x, notes: [...x.notes, plainMapNote(p)] } : x;
  });
  // The people the answers added (PILOT-FIX-6) are the same ones, added again from the same answers: kept with the plan.
  return { shots, planned: { scenes, notes: again.notes, ...(again.extras ? { extras: again.extras } : {}) }, shown };
}
