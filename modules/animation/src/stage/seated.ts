import type { RenderStageParams, StageActor, StagePose } from '@docengine/core';
import { placeOfSet } from './place.ts';
import { copiesMatched, copiesOf, personOf } from './places.ts';
import { spritePath } from './types.ts';
import { standingPose } from './walking.ts';

// ── A person who sits in a place stays seated there (SYS-1g, KI-714) ─────────────────────────────────────────────────
//
// Each pose of a person is a drawing of its own, and a seated drawing has its own seat drawn under the person, or none:
// render 4's officer sat at a desk on a chair in one drawing and on nothing in the next, its review official stamped on
// a chair, then on air. The choreography stood people up and sat them down again within a shot, so the chair came and
// went with each change of pose, and a person sat on air in the middle of a room (story 1 rebuilt: the officer in
// SH008, the review official in SH023, the court's man in SH090 to SH094, the depot's staff in SH067 to SH071). A person
// who sits in a place sits in one drawing there, one chair, from the first frame of the visit to the last; one who
// mostly stands there stands throughout.

/** A side of the frame a person walks on from or off to. */
const SIDES = new Set(['left', 'right', 'bottom', 'top']);

/** One person's copy through a visit to a place: the actors that play it, shot by shot, and how long each pose shows. */
interface Sitter {
  who: string;
  /** Where it last stood (its copies are told apart by where they stand, copiesMatched). */
  x: number;
  seatedMs: number;
  otherMs: number;
  /** Its seated drawings and the ms each shows, in the order first seen. */
  seats: Map<string, number>;
  /** The drawings it stands in and the ms each shows, in the order first seen. */
  stands: Map<string, number>;
}

/** The drawing shown longest of a tally (the first seen of those shown as long). */
const longest = (shown: ReadonlyMap<string, number>): string | null => {
  let best: string | null = null;
  let most = 0;
  for (const [sprite, ms] of shown) {
    if (ms > most) {
      best = sprite;
      most = ms;
    }
  }
  return best;
};

/** How long each of an actor's poses shows: from when it starts (its entrance, for the first) to the next or the exit. */
function shownMs(a: StageActor, sceneMs: number): { sprite: string; ms: number }[] {
  const off = Math.min(a.exit?.atMs ?? sceneMs, sceneMs);
  return a.poses.map((pose, k) => {
    const from = Math.max(k === 0 ? a.enter.atMs : pose.atMs, a.enter.atMs);
    const until = Math.min(a.poses[k + 1]?.atMs ?? off, off);
    return { sprite: pose.sprite, ms: Math.max(0, until - from) };
  });
}

/** An actor's poses with each one that shows the same drawing as the pose before it folded into it (a turn's start kept). */
function folded(poses: readonly StagePose[], turns: readonly number[]): StagePose[] {
  const out: StagePose[] = [];
  for (const pose of poses) {
    const last = out.at(-1);
    if (last && last.sprite === pose.sprite && !turns.includes(pose.atMs)) continue;
    out.push(pose);
  }
  return out;
}

export interface SeatedOptions {
  /** Whether a pose's drawing sits the person on a seat (sitsOnASeat of its words: a chair, a stool, a bench). */
  seated: (sprite: string) => boolean;
  /** The public-dir paths the run has (a person's base drawing, to stand in). */
  has: (path: string) => boolean;
  /** A pose sprite's share of its actor's height (STAGE-1): a pose drawn smaller than SEATED is not one they stand in. */
  poseScale?: ((sprite: string) => number | undefined) | undefined;
}

/**
 * Each person who sits in a place sits there in one drawing all through their visit to it (SYS-1g, KI-714), and one
 * who mostly stands there stands throughout. A visit is the shots of one place in a row (placeOfSet), each a straight
 * cut or a dissolve from the one before: a move in time within the place (a dip, KI-765) starts a new one, and so does
 * any other scene between. A person drawn more than once is each copy apart, told apart by where they stand
 * (copiesMatched, KI-767).
 *
 * - Whoever is shown seated for longer than standing in the visit (seated: the pose's words sit them on a seat) is
 *   drawn in one seated drawing in all its shots: the one they last sat in at this place, where they sat here before
 *   (one copy only), else the one shown longest, another copy of them keeping another where there is one. They pop on
 *   and off where they sit instead of walking (a chair walked on with them), keep their lines and hops, and turn round
 *   no more (the chair would turn with them: faceTheAction).
 * - Everyone else stands in it: each seated pose of theirs is the drawing they last stood in before it in the shot,
 *   else the next, else the one they stand in longest in the visit, else their base drawing. One with none of those
 *   keeps the seated pose, and a note says so.
 *
 * `sceneMs` and `dips` are by scene (a dip: the scene opens with one). The changed poses lose their sideways move (the
 * build keeps each head in place again after this).
 */
export function seatedThrough<T extends { params: RenderStageParams; notes: string[] }>(scenes: readonly (T | null)[], sceneMs: readonly number[], dips: readonly boolean[], o: SeatedOptions): (T | null)[] {
  const out = [...scenes];
  const standsIn = (sprite: string): boolean => !o.seated(sprite) && standingPose(sprite, o.poseScale);
  // Place → person → the seated drawing they last sat in there (one copy of them only).
  const sat = new Map<string, Map<string, string>>();
  for (let i = 0; i < scenes.length; ) {
    const first = scenes[i];
    if (!first) {
      i += 1;
      continue;
    }
    const place = placeOfSet(first.params.set) ?? '';
    let end = i + 1;
    while (place && end < scenes.length && scenes[end] && !dips[end] && placeOfSet(scenes[end]!.params.set) === place) end += 1;
    visit(i, end, place);
    i = end;
  }
  return out;

  function visit(from: number, until: number, place: string): void {
    // Each copy of each person through the visit, and how long each of its drawings shows. A shot's copies are matched
    // to those of the last shot of the visit that drew the person, as they were left there (copiesOf), as the build's
    // memory of the place matches them (blockingAfter, posingAfter).
    const byWho = new Map<string, Sitter[]>();
    const left = new Map<string, Sitter[]>();
    const of = new Map<string, Sitter>();
    for (let k = from; k < until; k++) {
      const p = scenes[k]!.params;
      const before = new Map([...left].map(([who, list]) => [who, list.map((s) => ({ x: s.x }))]));
      const match = copiesMatched(p, before);
      for (const a of p.actors) {
        const who = personOf(a);
        if (who === null) continue;
        const j = match.get(a.id);
        let s = j === undefined ? undefined : left.get(who)![j];
        if (!s) {
          s = { who, x: a.x, seatedMs: 0, otherMs: 0, seats: new Map(), stands: new Map() };
          byWho.set(who, [...(byWho.get(who) ?? []), s]);
        }
        of.set(`${k}\u0000${a.id}`, s);
        for (const { sprite, ms } of shownMs(a, sceneMs[k]!)) {
          if (ms <= 0) continue;
          if (o.seated(sprite)) {
            s.seatedMs += ms;
            s.seats.set(sprite, (s.seats.get(sprite) ?? 0) + ms);
          } else {
            s.otherMs += ms;
            if (standsIn(sprite)) s.stands.set(sprite, (s.stands.get(sprite) ?? 0) + ms);
          }
        }
      }
      for (const [who, as] of copiesOf(p)) {
        left.set(
          who,
          as.map((a) => {
            const s = of.get(`${k}\u0000${a.id}`)!;
            s.x = a.x;
            return s;
          }),
        );
      }
    }
    // The seated drawing each seated copy keeps. Copies of one person sit in different drawings where the visit has
    // enough of them (one drawing for each would seat twins side by side): each keeps the one it shows longest, the
    // copy seated longest first; one whose drawing another kept takes another of its own, else another the person sat
    // in during the visit, else the same.
    const kept = new Map<Sitter, string>();
    const here = place ? (sat.get(place) ?? new Map<string, string>()) : null;
    for (const [who, list] of byWho) {
      const sitters = [...list].sort((p, q) => q.seatedMs - p.seatedMs).filter((s) => s.seatedMs > s.otherMs);
      const all = new Map<string, number>();
      for (const s of list) for (const [sprite, ms] of s.seats) all.set(sprite, (all.get(sprite) ?? 0) + ms);
      const taken = new Set<string>();
      const untaken = (shown: ReadonlyMap<string, number>) => longest(new Map([...shown].filter(([sprite]) => !taken.has(sprite))));
      const keep = (s: Sitter, seat: string) => {
        kept.set(s, seat);
        taken.add(seat);
      };
      for (const s of sitters) {
        const before = here && list.length === 1 ? here.get(who) : undefined;
        const seat = before && o.has(before) ? before : longest(s.seats);
        if (seat && !taken.has(seat)) keep(s, seat);
      }
      for (const pick of [(s: Sitter) => untaken(s.seats), (s: Sitter) => untaken(all) ?? longest(s.seats)]) {
        for (const s of sitters) {
          if (kept.has(s)) continue;
          const seat = pick(s);
          if (seat) keep(s, seat);
        }
      }
      if (here && list.length === 1 && sitters[0] && kept.has(sitters[0])) here.set(who, kept.get(sitters[0])!);
    }
    if (place && here?.size) sat.set(place, here);
    for (let k = from; k < until; k++) {
      const f = scenes[k]!;
      let sitting = 0;
      let popped = 0;
      let stood = 0;
      let left = 0;
      const actors = f.params.actors.map((a) => {
        const s = of.get(`${k}\u0000${a.id}`);
        if (!s) return a;
        const seat = kept.get(s);
        if (seat) {
          const enter = SIDES.has(a.enter.from) ? { atMs: a.enter.atMs, from: 'none' as const } : a.enter;
          const exit = a.exit && SIDES.has(a.exit.to) ? { atMs: a.exit.atMs, to: 'none' as const } : a.exit;
          const same = a.poses.length === 1 && a.poses[0]!.sprite === seat && enter === a.enter && exit === a.exit && !a.turns?.length;
          if (same) return a;
          sitting += 1;
          if (enter !== a.enter || exit !== a.exit) popped += 1;
          const drawn = a.poses.find((x) => x.sprite === seat);
          const { dx: _dx, ...pose } = drawn ?? { atMs: 0, sprite: seat };
          const { turns: _turns, exit: _exit, ...rest } = a;
          return { ...rest, poses: [{ ...pose, atMs: 0 }], enter, ...(exit ? { exit } : {}) };
        }
        if (!a.poses.some((x) => o.seated(x.sprite))) return a;
        const base = spritePath.base(s.who);
        const visitStand = longest(s.stands) ?? (o.has(base) ? base : null);
        let still = 0;
        const poses = a.poses.map((pose, n) => {
          if (!o.seated(pose.sprite)) return pose;
          const before = a.poses.slice(0, n).reverse().find((x) => standsIn(x.sprite))?.sprite;
          const after = a.poses.slice(n + 1).find((x) => standsIn(x.sprite))?.sprite;
          const stand = before ?? after ?? visitStand;
          if (!stand) {
            still += 1;
            return pose;
          }
          return { atMs: pose.atMs, sprite: stand };
        });
        if (still) left += 1;
        if (still === a.poses.filter((x) => o.seated(x.sprite)).length) return a;
        stood += 1;
        return { ...a, poses: folded(poses, a.turns ?? []) };
      });
      if (!sitting && !stood && !left) continue;
      const notes = [
        sitting ? `${sitting} person(s) seated in this place sit in one drawing all through their time in it${popped ? ` (${popped} popping on or off where they sit, not walking)` : ''} (SYS-1g)` : null,
        stood ? `${stood} person(s) who mostly stand in this place stand in it throughout: their seated poses drawn standing (SYS-1g)` : null,
        left ? `${left} person(s) who mostly stand in this place keep a seated pose: they have no drawing to stand in` : null,
      ].filter((n): n is string => n !== null);
      out[k] = { ...f, params: sitting || stood ? { ...f.params, actors } : f.params, notes: [...f.notes, ...notes] };
    }
  }
}

/**
 * A scene with each pose drawn on a seat marked so for the renderer (KI-983): a chair is part of its drawing, and a hop
 * or the talking sway moved it with its sitter. Any other pose carries no mark. The same scene where nothing changes.
 */
export function withSeats(p: RenderStageParams, seated: (sprite: string) => boolean): RenderStageParams {
  const right = (pose: StagePose) => seated(pose.sprite) === !!pose.seated;
  if (p.actors.every((a) => a.poses.every(right))) return p;
  const marked = ({ seated: _was, ...pose }: StagePose): StagePose => ({ ...pose, ...(seated(pose.sprite) ? { seated: true } : {}) });
  const actors = p.actors.map((a) => (a.poses.every(right) ? a : { ...a, poses: a.poses.map((x) => (right(x) ? x : marked(x))) }));
  return { ...p, actors };
}
