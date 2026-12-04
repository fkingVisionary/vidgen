import { RenderStageParams } from '@docengine/core';
import type { BuiltScenes } from './build.ts';
import { bareScenes, spritesOf } from './motion.ts';
import type { PlannedScene } from './plan.ts';
import { isInsertCard } from './rules.ts';
import { needOfPath } from './types.ts';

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
 * carries on and reports them.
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
