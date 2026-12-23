import { RENDER_LIMITS, type NarratorBox, type RenderStageParams, type StageCameraKey } from '@docengine/core';
import { cameraAt, type CameraPose } from '@docengine/render';
import { CAPTIONS_CLEAR, bandShare, captionHits, figureAt, frameShare, onScreen, type CaptionHit } from './captions.ts';
import { keepActorsInFrame, type SpriteAspect } from './motion.ts';
import { isInsertCard } from './rules.ts';

/**
 * Faces and hands above the burned captions, by the camera (KI-894, extending KI-739).
 *
 * The captions rule moves a prop out from under the band and only reports a person: where they stand is the staging's.
 * In render 10 of story 1 that left two shots (SH018, SH019) with every face under the captions for the whole shot:
 * small people in a big set, the camera pushed in with its centre high, so the floor line they stand on came out in
 * the band. No person had to move for it; the camera only had to look a little further down.
 *
 * So once a shot's camera is final for the shot, and before its cut is joined, the camera is re-framed by the smallest
 * change that clears the people, tried in this order:
 * - looking down, each camera key only as far as it needs;
 * - after a cut within one place, opening on the last shot's framing of the place and looking down from there;
 * - the whole shot closer or wider in small steps (closer first, the smallest first), looking down again.
 *
 * A re-framing is kept only when the people are better off by the captions rule's own test (fewer faces under, then
 * fewer people, then fewer moments), no one and no object is newly under, and the caller's test of every other
 * guarantee holds (`ok`). Only the camera's keys change: no person, object, caption or narrator is moved. What no such
 * camera clears is left as framed, named in a note, and still counted by the captions check.
 */

export const FACES_CLEAR = {
  /**
   * The band reckoned this much larger by the pass (up and to each side, a share of the frame): what it clears stays
   * clear of the rule by that much.
   */
  pad: 0.01,
  /** A key looks down in steps of this (set units; keys keep three decimals). */
  step: 0.002,
  /** Rounds of looking further down where the camera's path between two clear keys still passes under the band. */
  pathRounds: 30,
  /** The whole shot closer or wider by this factor to the n-th power, n = 1..zoomSteps each way (closer first). */
  zoomStep: 1.04,
  zoomSteps: 18,
} as const;

export interface FacesOpts {
  /** A sprite's width against its height (absent: a standing figure's). */
  aspect?: SpriteAspect;
  /** The large objects' sprites (a vehicle): not checked against the captions. */
  large?: ReadonlySet<string>;
  /** The framing the last shot of this place ended on, when this shot follows it at a cut (not a dip). */
  carry?: { zoom: number; x: number; y: number } | null;
  /**
   * Every existing guarantee, the candidate against the shot as it came: valid, no one cut off more, the narrator's
   * corner, the camera's pace, the stillness, the cut.
   */
  ok: (before: RenderStageParams, after: RenderStageParams) => boolean;
}

export interface FacesCleared {
  /** The shot re-framed (its camera keys only), or the very object given where nothing was kept. */
  params: RenderStageParams;
  changed: boolean;
  notes: string[];
  /** How it was done: looking down, opening on the carried framing, or a change of zoom. */
  how: 'tilt' | 'carry' | 'zoom' | null;
  /** The people still under the captions by the rule. */
  left: CaptionHit[];
  /** The candidates tried, and those of them the caller's test refused. */
  tried: number;
  refused: number;
}

interface Box {
  x0: number;
  x1: number;
  y0: number;
  y1: number;
}

/** How people stand with the captions, best first: faces under, people under, moments under the padded band, shares. */
type Rank = [number, number, number, number];

const round3 = (v: number) => Math.round(v * 1000) / 1000;
const floor3 = (v: number) => Math.floor(v * 1000 + 1e-6) / 1000;
const people = (hits: readonly CaptionHit[]) => hits.filter((h) => h.kind !== 'prop');
const paddedBand = (band: Box): Box => ({ x0: band.x0 - FACES_CLEAR.pad, x1: band.x1 + FACES_CLEAR.pad, y0: band.y0 - FACES_CLEAR.pad, y1: band.y1 });

/** Whether a figure's face or hands are under `band` as `cam` shows it (the rule's own shares, at one moment). */
export function underAt(fig: Box, cam: CameraPose, band: Box): 'face' | 'hands' | null {
  if (frameShare(onScreen(fig, cam)) <= 0) return null;
  const C = CAPTIONS_CLEAR;
  const h = fig.y1 - fig.y0;
  if (bandShare(onScreen({ ...fig, y1: fig.y0 + h * C.faceTop }, cam), band) >= C.faceShare) return 'face';
  if (bandShare(onScreen({ ...fig, y0: fig.y0 + h * C.hands[0], y1: fig.y0 + h * C.hands[1] }, cam), band) >= C.handsShare) return 'hands';
  return null;
}

interface Moment {
  ms: number;
  figs: { id: string; fig: Box }[];
}

/** Each moment the rule looks at, with the figures on stage then. */
function momentsOf(p: RenderStageParams, sceneMs: number, aspect?: SpriteAspect): Moment[] {
  const out: Moment[] = [];
  for (let ms = 0; ms < sceneMs; ms += CAPTIONS_CLEAR.stepMs) out.push({ ms, figs: p.actors.filter((a) => ms >= a.enter.atMs && !(a.exit && ms >= a.exit.atMs)).map((a) => ({ id: a.id, fig: figureAt(a, ms, aspect) })) });
  return out;
}

/** The moments someone's face or hands are under the band along the camera's own path. */
const underOnPath = (moments: readonly Moment[], keys: readonly StageCameraKey[], band: Box): number[] =>
  moments
    .filter((m) => {
      const cam = cameraAt(keys, m.ms);
      return m.figs.some((f) => underAt(f.fig, cam, band));
    })
    .map((m) => m.ms);

const rankOf = (hits: readonly CaptionHit[], under: number): Rank => {
  const who = people(hits);
  return [who.filter((h) => h.kind === 'face').length, who.length, under, who.reduce((n, h) => n + h.share, 0)];
};

/**
 * How people stand with the captions in a shot, best first: [faces under, people under, the moments anyone is under
 * the padded band, the sum of their shares]; props are not counted.
 */
export function peopleRank(p: RenderStageParams, sceneMs: number, band: NarratorBox, o: { aspect?: SpriteAspect; large?: ReadonlySet<string> } = {}): Rank {
  return rankOf(captionHits(p, sceneMs, band, o), underOnPath(momentsOf(p, sceneMs, o.aspect), p.camera.keys, paddedBand(band)).length);
}

/** Whether rank `a` is better than `b`: the first place they differ (by more than a rounding error) is lower in `a`. */
export const rankLess = (a: readonly number[], b: readonly number[]): boolean => {
  for (let i = 0; i < a.length; i++) {
    if (a[i]! < b[i]! - 1e-9) return true;
    if (a[i]! > b[i]! + 1e-9) return false;
  }
  return false;
};

/**
 * How many of the moments the rule looks at have someone's face or hands under the band (the rule's shares, the band
 * as it is), along the camera's own path.
 */
export function underMoments(p: RenderStageParams, sceneMs: number, band: NarratorBox, aspect?: SpriteAspect): number {
  return underOnPath(momentsOf(p, sceneMs, aspect), p.camera.keys, band).length;
}

interface Candidate {
  how: 'tilt' | 'carry' | 'zoom';
  keys: StageCameraKey[];
  what: string;
}

/**
 * The camera re-framed so no face and no hands are under the captions (see the file's comment); the params as they
 * came (the same object) where nothing is under, or where no candidate holds.
 */
export function facesClear(p: RenderStageParams, sceneMs: number, band: NarratorBox, o: FacesOpts): FacesCleared {
  const look = { ...(o.aspect ? { aspect: o.aspect } : {}), ...(o.large ? { large: o.large } : {}) };
  const none = (left: CaptionHit[] = []): FacesCleared => ({ params: p, changed: false, notes: [], how: null, left, tried: 0, refused: 0 });
  if (isInsertCard(p) || !p.actors.length || !p.camera.keys.length) return none();
  const hits0 = captionHits(p, sceneMs, band, look);
  // The rule passes: the shot is left alone, even where someone only touches the pad.
  if (!people(hits0).length) return none();
  const F = FACES_CLEAR;
  const padded = paddedBand(band);
  // The people do not move, so the moments are the same for every camera tried.
  const moments = momentsOf(p, sceneMs, o.aspect);
  const rank0 = rankOf(hits0, underOnPath(moments, p.camera.keys, padded).length);
  const foot = p.set.foot ?? 0;
  // How far down a key may look: inside the room its zoom leaves (and the set's carried-down foot), and no further than
  // the frame pass leaves it, so no later framing of the actors undoes the look down. A shot the frame pass would
  // change as it is has no such limit to go by: its keys stay where they are.
  const settled = keepActorsInFrame(p, o.aspect).changed === 0;
  const framed = (k: StageCameraKey) => keepActorsInFrame({ ...p, camera: { keys: [{ ...k, atMs: 0 }] } }, o.aspect).changed === 0;
  const limitOf = (k: StageCameraKey): number => {
    const room = Math.max(0, floor3(0.5 - 0.5 / k.zoom));
    const most = floor3(room + foot);
    if (!settled || !framed(k)) return k.y;
    let y = k.y;
    for (let v = round3(k.y + F.step); v <= most + 1e-9; v = round3(v + F.step)) {
      if (!framed({ ...k, y: v })) break;
      y = v;
    }
    return y;
  };
  // The span a key's framing is on screen in: from the key before it to the key after it.
  const spanOf = (keys: readonly StageCameraKey[], i: number) => moments.filter((m) => (i === 0 || m.ms > keys[i - 1]!.atMs) && (i === keys.length - 1 || m.ms < keys[i + 1]!.atMs));
  const clearAtKey = (k: StageCameraKey, span: readonly Moment[]) => !span.some((m) => m.figs.some((f) => underAt(f.fig, k, padded)));
  /**
   * Each key looking down only as far as it needs (its limit where that is not enough), then further where the path
   * between keys still passes under.
   */
  const tilted = (keys: readonly StageCameraKey[]): StageCameraKey[] => {
    const limits = keys.map((k) => limitOf(k));
    let out = keys.map((k, i) => {
      const span = spanOf(keys, i);
      if (clearAtKey(k, span)) return k;
      for (let v = round3(k.y + F.step); v <= limits[i]! + 1e-9; v = round3(v + F.step)) if (clearAtKey({ ...k, y: v }, span)) return { ...k, y: v };
      return { ...k, y: Math.max(k.y, limits[i]!) };
    });
    for (let round = 0; round < F.pathRounds; round++) {
      const under = underOnPath(moments, out, padded);
      if (!under.length) break;
      const raise = new Set<number>();
      for (const ms of under) {
        let i = 0;
        while (i + 1 < out.length && out[i + 1]!.atMs <= ms) i++;
        raise.add(i);
        if (i + 1 < out.length) raise.add(i + 1);
      }
      const next = out.map((k, i) => (raise.has(i) && k.y + F.step <= limits[i]! + 1e-9 ? { ...k, y: round3(k.y + F.step) } : k));
      if (next.every((k, i) => k === out[i])) break;
      out = next;
    }
    return out;
  };
  // A key at another zoom and aim, inside the camera's limits and the room that zoom leaves.
  const clampKey = (k: StageCameraKey, zoom: number, x: number): StageCameraKey => {
    const z = round3(Math.min(RENDER_LIMITS.maxZoom, Math.max(1, zoom)));
    const room = Math.max(0, floor3(0.5 - 0.5 / z));
    return { ...k, zoom: z, x: Math.max(-room, Math.min(room, round3(x))), y: Math.max(-room, Math.min(floor3(room + foot), k.y)) };
  };
  const reframed = (keys: StageCameraKey[]) => keepActorsInFrame({ ...p, camera: { keys } }, o.aspect).params.camera.keys;
  // What a candidate is said to do goes by the keys it ends on, not by the step asked for: the camera's limits and
  // keeping everyone in frame can leave a key short of the step, and a key with nothing under it looks no further down.
  const lower = (from: readonly StageCameraKey[], to: readonly StageCameraKey[]) => to.some((k, i) => k.y > (from[i] ?? k).y + 1e-9);
  const zoomWords = (to: readonly StageCameraKey[]): string[] => {
    const shares = to.map((k, i) => ((d) => Math.sign(d) * Math.round(Math.abs(d) * 100))(k.zoom / (p.camera.keys[i] ?? k).zoom - 1));
    const said = (word: string, most: number, sign: number) => `${word} by ${shares.every((s) => s === sign * most) ? '' : 'up to '}${most}%`;
    const [closer, wider] = [Math.max(0, ...shares), Math.max(0, ...shares.map((s) => -s))];
    return [...(closer ? [said('closer', closer, 1)] : []), ...(wider ? [said('wider', wider, -1)] : [])];
  };
  // The candidates in the order they are tried, each worked out only when the ones before it did not clear the shot.
  function* candidates(): Generator<Candidate> {
    const keys = p.camera.keys;
    yield { how: 'tilt', keys: tilted(keys), what: 'looking down' };
    // After a cut within one place: opening on the last shot's own framing (no cut of framing at all), then looking
    // down after it.
    if (o.carry) {
      const first = clampKey(keys[0]!, o.carry.zoom, o.carry.x);
      const carried = [{ ...first, y: o.carry.y }, ...keys.slice(1)];
      const opened = [carried[0]!, ...tilted(carried).slice(1)];
      yield { how: 'carry', keys: opened, what: `opening on the last shot's framing of this place${lower(carried, opened) ? ' and looking down' : ''}` };
    }
    for (let n = 1; n <= F.zoomSteps; n++) {
      for (const f of [F.zoomStep ** n, F.zoomStep ** -n]) {
        const zoomed = reframed(keys.map((k) => clampKey(k, k.zoom * f, k.x)));
        const down = tilted(zoomed);
        yield { how: 'zoom', keys: down, what: [...zoomWords(zoomed), ...(lower(zoomed, down) ? ['looking down'] : [])].join(' and ') || 're-aimed' };
      }
    }
  }
  const propsWere = new Set(hits0.filter((h) => h.kind === 'prop').map((h) => h.id));
  const wasFace = new Set(people(hits0).filter((h) => h.kind === 'face').map((h) => h.id));
  const wasAny = new Set(people(hits0).map((h) => h.id));
  const seen = new Set<string>([JSON.stringify(p.camera.keys)]);
  let tried = 0;
  let refused = 0;
  let best: { cand: Candidate; params: RenderStageParams; hits: CaptionHit[]; rank: Rank } | null = null;
  for (const cand of candidates()) {
    const key = JSON.stringify(cand.keys);
    if (seen.has(key)) continue;
    seen.add(key);
    tried++;
    const q: RenderStageParams = { ...p, camera: { ...p.camera, keys: cand.keys } };
    const hits = captionHits(q, sceneMs, band, look);
    const rank = rankOf(hits, underOnPath(moments, cand.keys, padded).length);
    // Kept only when the people are better off than the best so far, no prop is newly under, no one has a face under
    // who had none, no one is under who was not, and the caller's test holds.
    if (!rankLess(rank, best ? best.rank : rank0)) continue;
    if (hits.some((h) => (h.kind === 'prop' && !propsWere.has(h.id)) || (h.kind === 'face' && !wasFace.has(h.id)) || (h.kind === 'hands' && !wasAny.has(h.id)))) continue;
    if (!o.ok(p, q)) {
      refused++;
      continue;
    }
    best = { cand, params: q, hits, rank };
    // Clear by the rule: the search ends on the smallest change that does it.
    if (!people(hits).length) break;
  }
  const named = (hits: readonly CaptionHit[]) => hits.map((h) => `the ${h.kind} of ${h.id} ${Math.round(h.share * 100)}%`).join(', ');
  if (!best) {
    const still = people(hits0).map((h) => `the ${h.kind} of ${h.id} (${Math.round(h.share * 100)}% of its time)`).join(', ');
    return { ...none(people(hits0)), notes: [`${still} under the captions left as framed: no look down, carried opening or change of zoom that keeps the shot as good clears them (KI-739, KI-894)`], tried, refused };
  }
  const left = people(best.hits);
  const note = `the camera re-framed (${best.cand.what}) so ${left.length ? 'less is' : 'no face and no hands are'} under the captions (${named(people(hits0))} of their time before${left.length ? `; left: ${named(left)}` : ''}) (KI-739, KI-894)`;
  return { params: best.params, changed: true, notes: [note], how: best.cand.how, left, tried, refused };
}
