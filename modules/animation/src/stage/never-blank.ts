import { RenderStageParams } from '@docengine/core';
import type { BuiltScenes } from './build.ts';
import { bareScenes, spritesOf } from './motion.ts';
import type { PlannedScene } from './plan.ts';
import { needOfPath } from './types.ts';

/**
 * Never blank (2026-12-07). The first live look test showed a shot as a blank
 * beige card with a small "Illustration" label: its set had failed the asset
 * QA, its background was dropped, and nothing replaced it. A blank card, a
 * placeholder or another shot's place must never reach a video.
 *
 * A render and the look bench both ask, once their scenes are built and
 * before anything is rendered, which shots cannot be shown:
 *
 * - a shot whose OWN set failed the asset QA after its bounded repaints (each
 *   told what the one before was rejected for): the shot fails with the QA's
 *   reasons. It is not quietly moved into another shot's place;
 * - a stage scene left with no set picture at all (and that is not an insert
 *   card holding its object): the blank card;
 * - a scene that would show a MOCK placeholder picture in a run whose image
 *   provider is real (a library item painted by an earlier mock run).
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

const setKeyOf = (params: unknown): string | null => {
  const p = RenderStageParams.safeParse(params);
  const bg = p.success ? p.data.set.background : undefined;
  const need = bg ? needOfPath(bg) : null;
  return need?.kind === 'set' ? need.key : null;
};

export function unshowableShots(a: {
  /** The scenes as planned (each with the set it asked for, before any set is borrowed). */
  planned: readonly PlannedScene[];
  /** The scenes as they would be rendered. */
  built: Pick<BuiltScenes, 'final' | 'reports'>;
  /** Set key → its rejection, for every set the asset QA rejected. */
  rejectedSets: ReadonlyMap<string, RejectedSet>;
  /** Public-dir paths of MOCK placeholder pictures, when the run's image provider is real (else none). */
  mockPictures?: ReadonlySet<string>;
}): UnshowableShot[] {
  const out: UnshowableShot[] = [];
  const add = (id: string, shotKey: string | null | undefined, why: string) => {
    if (!out.some((x) => x.id === id && x.why === why)) out.push({ id, shotKey: shotKey ?? null, why });
  };
  for (const scene of a.planned) {
    if (scene.template !== 'stage') continue;
    // The staging the scene is rendered with: its own, or the simple staging kept behind it when its actors were lost.
    const usedFallback = scene.source !== 'fallback' && !!scene.fallback && a.built.reports.find((r) => r.id === scene.id)?.source === 'fallback';
    const key = setKeyOf(usedFallback ? scene.fallback!.params : scene.params);
    const rejected = key ? a.rejectedSets.get(key) : undefined;
    if (key && rejected) {
      const reasons = rejected.reasons.length ? rejected.reasons.slice(0, 6).join('; ') : 'no reason was recorded';
      add(scene.id, scene.shotKey, `its set ${key} failed the asset QA after ${rejected.attempts} attempt(s), each told what the one before was rejected for (${reasons})`);
    }
  }
  const bare = new Set(bareScenes(a.built.final));
  for (const scene of a.built.final) {
    if (bare.has(scene.id)) add(scene.id, scene.shotKey, 'no set could be had for it and there was none to stand in: it would be a blank card');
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
