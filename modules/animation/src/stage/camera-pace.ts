import type { StageCameraKey } from '@docengine/core';
import { STAGE_MOTION, cameraAt, type CameraPose } from '@docengine/render';
import { plainChange } from './framing.ts';

/**
 * The camera's pace (KI-825).
 *
 * Story 1's full run on the system (SYS-6, sim 162) had the camera push in and straight back out (or pull back and
 * straight back in) in 21 of its 106 shots: a beat of the choreographer's moved it in on a word, the next one moved it
 * back on the next, with no moment at the framing between. Four independent reviewers read it as the picture
 * "breathing". And 8 shots cut to the same place on the last shot's framing (KI-734) and then slid 5 to 16% of the
 * frame to their own framing in 400 ms: the cut was continuous, and the jump came a few frames later.
 *
 * Both are the camera moving faster than a camera does, so the rules are about pace, whatever the story:
 * - a move of the camera takes at least `paceMs` of its size (the larger of its change of zoom and of aim, as a share
 *   of the frame) where it follows a cut within one place;
 * - between a move in and a move back out (or out and back in), the camera holds at least `holdMs`.
 * The next full run (SYS-9, sim 241) still had 17 of its 107 stage shots push in and back out, nearly all held exactly
 * the 1 s the first rule asked between: two of four independent reviewers called eight of them the camera "breathing"
 * ("zoom pumps … one smooth move"), holds of up to 2.5 s among them. A move and the one undoing it within 3 s read as
 * one gesture there and back, so `holdMs` is 3 s (KI-853), the still check's own limit: a camera that held that long
 * had nothing else to do. Every one of those was a slow move (11) or a slow move and a snap (6). A punch in and a punch
 * back out, both snaps (the still check's beats in a lively cartoon, ensureMotion), read as two cuts in and out, not
 * one gesture: they keep the first rule's `punchHoldMs`.
 * A breath is mended (breathFixes) by one move instead: straight to where the camera ends where that is a move of its
 * own, else slowly to the framing it turned at over the whole of both moves; else by staying on the framing moved to,
 * holding off the move back, or skipping the move it would undo; a
 * first move too fast by easing it longer, later, straight on to the framing after it or part of the way; else, where
 * the framing it moves to is a plain change (FRAMING_CUT), by cutting straight to it at the cut (a cut in or out, as an
 * editor would), else by holding the framing it opened on. Each change is checked by the caller (someone cut off, the
 * narrator's corner or the captions filled, too long without motion), and the one leaving the fewest faults is kept
 * (steadyCamera).
 */
export const CAMERA_PACE = {
  /** The least time a move after a cut within one place takes: this, plus `msPerShare` for each share of the frame it changes. */
  baseMs: 400,
  msPerShare: 6000,
  /** A change of zoom this large (factor less 1) or larger is a move the camera is seen to make (and a reversal of two, a breath). */
  minZoom: 0.05,
  /** The camera holds at least this long between a move and one that reverses it (KI-853: 1 s still read as a pump). */
  holdMs: 3000,
  /** ...or this long between a punch in and a punch back out, both snaps (KI-825's least; KI-853). */
  punchHoldMs: 1000,
  /** Under this (zoom factor less 1) a key changes no zoom. */
  sameZoom: 0.005,
  /** Under this (a share of the frame) a key changes no aim (KI-865). */
  sameAim: 0.005,
  /** A change of aim this large (a share of the frame, across or up and down) or larger is a pan the camera is seen to make (KI-865). */
  minAim: 0.03,
  /** A shot's first move that starts within this of a cut within one place is seen as part of the cut. */
  afterCutMs: 600,
} as const;

/** How much a move changes the picture: the larger of its change of zoom (factor less 1) and of aim (as a share of the frame). */
export function moveSize(a: CameraPose, b: CameraPose): number {
  const ratio = Math.max(a.zoom, b.zoom) / Math.min(a.zoom, b.zoom) - 1;
  const shift = Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y)) * Math.max(a.zoom, b.zoom);
  return Math.max(ratio, shift);
}

/** The least time a move of this size takes after a cut within one place. */
export const paceMs = (size: number): number => Math.round(CAMERA_PACE.baseMs + size * CAMERA_PACE.msPerShare);

/** When the move into key `i` happens on screen: a smooth key eases over its whole span, a snap one over its last snapMs. */
export function moveSpan(keys: readonly StageCameraKey[], i: number): [number, number] {
  const a = keys[i - 1]!;
  const b = keys[i]!;
  return b.ease === 'smooth' ? [a.atMs, b.atMs] : [b.atMs - Math.min(STAGE_MOTION.snapMs, b.atMs - a.atMs), b.atMs];
}

/** The first key the camera moves into (its framing other than the first key's: keys before it only hold), or -1: none. */
export function firstMove(keys: readonly StageCameraKey[]): number {
  for (let i = 1; i < keys.length; i++) if (moveSize(keys[0]!, keys[i]!) >= CAMERA_PACE.sameZoom) return i;
  return -1;
}

/**
 * Whether a shot's first move keeps a camera's pace after a cut within one place: too small to be seen (`minZoom` of
 * the frame), starting `afterCutMs` or more after the cut, or no faster than `paceMs` of its size. Keys that only hold
 * the opening framing are no move: the first is the one after them.
 */
export function openingKeepsPace(keys: readonly StageCameraKey[]): boolean {
  const i = firstMove(keys);
  if (i < 0) return true;
  const size = moveSize(keys[i - 1]!, keys[i]!);
  const [fromMs, toMs] = moveSpan(keys, i);
  return size < CAMERA_PACE.minZoom || fromMs - keys[0]!.atMs >= CAMERA_PACE.afterCutMs || toMs - fromMs >= paceMs(size);
}

/** A run of moves zooming one way: the keys they move into (`first` to `last`), when, and the change of zoom (factor less 1, signed). */
export interface ZoomLeg {
  first: number;
  last: number;
  fromMs: number;
  toMs: number;
  change: number;
}

/** The camera's zoom legs: consecutive moves that zoom the same way, one leg (a move that only aims is not one). */
export function zoomLegs(keys: readonly StageCameraKey[]): ZoomLeg[] {
  const legs: ZoomLeg[] = [];
  for (let i = 1; i < keys.length; i++) {
    const r = keys[i]!.zoom / keys[i - 1]!.zoom - 1;
    if (Math.abs(r) < CAMERA_PACE.sameZoom) continue;
    const [fromMs, toMs] = moveSpan(keys, i);
    const prev = legs[legs.length - 1];
    if (prev && prev.change > 0 === r > 0) Object.assign(prev, { last: i, toMs, change: (1 + prev.change) * (1 + r) - 1 });
    else legs.push({ first: i, last: i, fromMs, toMs, change: r });
  }
  return legs;
}

/** A move and the one after it that reverses it, both seen (`minZoom`), with less than `leastMs` between them. */
export interface Breath {
  a: ZoomLeg;
  b: ZoomLeg;
  holdMs: number;
  /** What the camera should have held between them: `holdMs`, or `punchHoldMs` between two snaps. */
  leastMs: number;
}

/** Whether every key of a leg is a snap: a punch, on screen for at most `snapMs`. */
const punch = (keys: readonly StageCameraKey[], leg: { first: number; last: number }) => keys.slice(leg.first, leg.last + 1).every((k) => k.ease === 'snap');

/** The camera's breaths: each zoom leg reversed by the next one with less than `holdMs` (two punches: `punchHoldMs`) held between them. */
export function breaths(keys: readonly StageCameraKey[]): Breath[] {
  const legs = zoomLegs(keys);
  const out: Breath[] = [];
  for (let i = 1; i < legs.length; i++) {
    const a = legs[i - 1]!;
    const b = legs[i]!;
    if (Math.abs(a.change) < CAMERA_PACE.minZoom || Math.abs(b.change) < CAMERA_PACE.minZoom) continue;
    const hold = b.fromMs - a.toMs;
    const leastMs = punch(keys, a) && punch(keys, b) ? CAMERA_PACE.punchHoldMs : CAMERA_PACE.holdMs;
    if (hold < leastMs) out.push({ a, b, holdMs: hold, leastMs });
  }
  return out;
}

/**
 * A run of moves panning one way on one axis (`x` across, `y` up and down; a move that pans neither way on it is not
 * one): the keys they move into (`first` to `last`), when, how far (a share of the frame, signed: right or down is more)
 * and the change of zoom over them (factor less 1, signed).
 */
export interface AimLeg {
  first: number;
  last: number;
  fromMs: number;
  toMs: number;
  by: number;
  zoom: number;
}

function aimLegs(keys: readonly StageCameraKey[], axis: 'x' | 'y'): AimLeg[] {
  const legs: AimLeg[] = [];
  for (let i = 1; i < keys.length; i++) {
    const p = keys[i - 1]!;
    const q = keys[i]!;
    const by = (q[axis] - p[axis]) * Math.max(p.zoom, q.zoom);
    if (Math.abs(by) < CAMERA_PACE.sameAim) continue;
    const zoom = q.zoom / p.zoom - 1;
    const [fromMs, toMs] = moveSpan(keys, i);
    const prev = legs[legs.length - 1];
    if (prev && prev.by > 0 === by > 0) Object.assign(prev, { last: i, toMs, by: prev.by + by, zoom: (1 + prev.zoom) * (1 + zoom) - 1 });
    else legs.push({ first: i, last: i, fromMs, toMs, by, zoom });
  }
  return legs;
}

/** A pan and the one after it that pans straight back on the same axis, both seen (`minAim`), with less than `holdMs` between them. */
export interface Wobble {
  axis: 'x' | 'y';
  a: AimLeg;
  b: AimLeg;
  holdMs: number;
}

/**
 * The camera's wobbles (KI-865): each pan reversed by the next on the same axis, both seen (`minAim` of the frame), with
 * less than `holdMs` held between them. A pan there and straight back reads as the camera wobbling, as a zoom in and
 * straight back out reads as it breathing (breaths, which count zoom only): SYS-11 and SYS-12's reviewers both named
 * the shot whose camera panned 7% across and, 0.8 s later, 7% straight back. Not one: two pans of snaps only (a shake,
 * or two punches that read as cuts), nor a pan back while the zoom goes on the same way through both (the camera
 * curving on its way in or out, one gesture).
 */
export function wobbles(keys: readonly StageCameraKey[]): Wobble[] {
  const out: Wobble[] = [];
  for (const axis of ['x', 'y'] as const) {
    const legs = aimLegs(keys, axis);
    for (let i = 1; i < legs.length; i++) {
      const a = legs[i - 1]!;
      const b = legs[i]!;
      if (Math.abs(a.by) < CAMERA_PACE.minAim || Math.abs(b.by) < CAMERA_PACE.minAim) continue;
      const holdMs = b.fromMs - a.toMs;
      if (holdMs >= CAMERA_PACE.holdMs || (punch(keys, a) && punch(keys, b))) continue;
      if (Math.abs(a.zoom) >= CAMERA_PACE.minZoom && Math.abs(b.zoom) >= CAMERA_PACE.minZoom && a.zoom > 0 === b.zoom > 0) continue;
      out.push({ axis, a, b, holdMs });
    }
  }
  return out.sort((p, q) => p.a.fromMs - q.a.fromMs);
}

const round = (ms: number) => Math.round(ms);
const pct = (n: number) => `${Math.round(Math.abs(n) * 100)}%`;
const way = (change: number) => (change > 0 ? 'in' : 'out');
const back = (change: number) => (change > 0 ? 'back out' : 'back in');

/**
 * The ways to take one breath out, in the order tried (KI-853: one move, as an editor would have the camera make, before
 * two held apart):
 * - where the camera ends a seen move (`minZoom`) from where it was before the first, the move it would undo left out:
 *   it goes straight from where it was to where the move back leaves it, one move;
 * - else one slow move to the framing it turned at, over the whole of both moves and the hold between (the move back,
 *   and every key after it that only held or aimed it, go): the camera keeps moving where it would have, one way;
 * - the camera staying on the framing it moved to (the move back and every key after it go, where they only held or
 *   aimed it);
 * - the move back held off until the camera has held `leastMs` (its keys later by as much, where they still come before
 *   the next key and the shot's end);
 * - the move it would undo left out, where that is no move of its own.
 */
function breathFixes(keys: readonly StageCameraKey[], br: Breath, sceneMs: number): { keys: StageCameraKey[]; how: string }[] {
  const out: { keys: StageCameraKey[]; how: string }[] = [];
  const { a, b } = br;
  const delta = br.leastMs - br.holdMs;
  const start = keys[a.first - 1]!;
  const turn = keys[b.first - 1]!;
  const next = keys[b.last + 1];
  const lastAt = keys[b.last]!.atMs + delta;
  const onlyHeldAfter = keys.slice(b.last + 1).every((k) => Math.abs(k.zoom / keys[b.last]!.zoom - 1) < CAMERA_PACE.sameZoom);
  const skipped = { keys: [...keys.slice(0, a.first), ...keys.slice(b.first)], how: `the move ${way(a.change)} it would undo left out` };
  const ownMove = Math.abs(keys[b.last]!.zoom / start.zoom - 1) >= CAMERA_PACE.minZoom;
  if (ownMove) out.push({ ...skipped, how: `${skipped.how}: one move ${way(keys[b.last]!.zoom - start.zoom)} to where the camera ends` });
  if (onlyHeldAfter && turn.atMs > start.atMs) {
    const end = round(Math.max(turn.atMs, b.toMs));
    out.push({ keys: [...keys.slice(0, a.first), { ...turn, atMs: end, ease: 'smooth' }], how: `one slow move ${way(a.change)} instead, to the framing it turned at over ${end - round(start.atMs)} ms, where it stays` });
  }
  if (onlyHeldAfter) out.push({ keys: keys.slice(0, b.first), how: `the camera stays on the framing it moved ${way(a.change)} to` });
  if (lastAt < (next ? next.atMs : sceneMs)) {
    const hold = { ...turn, atMs: round(b.fromMs + delta), ease: 'smooth' as const };
    const moved = keys.slice(b.first, b.last + 1).map((k) => ({ ...k, atMs: round(k.atMs + delta) }));
    const before = keys.slice(0, b.first).filter((k) => k.atMs < hold.atMs);
    const held = [...before, ...(before[before.length - 1]!.atMs < hold.atMs ? [hold] : []), ...moved, ...keys.slice(b.last + 1)];
    out.push({ keys: held, how: `the move ${back(a.change)} held off ${delta} ms, so the camera holds ${br.leastMs} ms between` });
  }
  if (!ownMove) out.push(skipped);
  return out;
}

/** How many ways a camera breaks its pace: its breaths, and (where `opened`) a first move too fast after the cut. */
export function paceFaults(keys: readonly StageCameraKey[], opened: boolean): number {
  return breaths(keys).length + (opened && !openingKeepsPace(keys) ? 1 : 0);
}

/**
 * The ways to bring a shot's first move to a camera's pace after a cut within one place (KI-734, KI-760), in the order
 * tried: eased over its whole span where that is long enough; its key later, by as much as it needs, where that still
 * comes before the next key and the shot's end; every key from it on later by as much (so a hold after it is kept),
 * where the last still comes before the shot's end; that key skipped, the camera easing straight on to the next where
 * that is slow enough; that key's framing only part of the way there, as far as a camera moves in its time (at least
 * three tenths of the way); where its framing is a plain change from the one the shot opened on, the shot opening on
 * it instead, a cut in (or out, or across) at the cut (`cut`: the shot no longer opens on the last one's framing); the
 * move gone, the camera holding the framing it opened on until its next move or the shot's end. Keys before the first
 * move that only hold the framing are kept as they are.
 */
function openingFixes(keys: readonly StageCameraKey[], sceneMs: number): { keys: StageCameraKey[]; how: string; cut?: true }[] {
  const i = firstMove(keys);
  if (i < 0) return [];
  const held = keys.slice(0, i - 1);
  const [k0, k1, k2] = [keys[i - 1]!, keys[i]!, keys[i + 1]];
  const after = keys.slice(i + 1);
  const need = paceMs(moveSize(k0, k1));
  const out: { keys: StageCameraKey[]; how: string; cut?: true }[] = [];
  if (k1.atMs - k0.atMs >= need) out.push({ keys: [...held, k0, { ...k1, ease: 'smooth' }, ...after], how: `eased over its ${k1.atMs - k0.atMs} ms` });
  const at = k0.atMs + need;
  if (at < (k2 ? k2.atMs : sceneMs)) out.push({ keys: [...held, k0, { ...k1, atMs: at, ease: 'smooth' }, ...after], how: `eased over ${need} ms` });
  const delta = at - k1.atMs;
  if (k2 && delta > 0 && keys[keys.length - 1]!.atMs + delta < sceneMs) out.push({ keys: [...held, k0, { ...k1, atMs: at, ease: 'smooth' }, ...after.map((k) => ({ ...k, atMs: k.atMs + delta }))], how: `eased over ${need} ms, the camera's moves after it ${delta} ms later` });
  if (k2 && k2.atMs - k0.atMs >= paceMs(moveSize(k0, k2))) out.push({ keys: [...held, k0, { ...k2, ease: 'smooth' }, ...keys.slice(i + 2)], how: 'eased straight on to the framing after it' });
  // Or it goes only as far as a camera moves in its time.
  const share = (k1.atMs - k0.atMs - CAMERA_PACE.baseMs) / CAMERA_PACE.msPerShare / moveSize(k0, k1);
  if (share >= 0.3 && share < 1) {
    const part = (a: number, b: number) => Math.round((a + (b - a) * share) * 1000) / 1000;
    out.push({ keys: [...held, k0, { ...k1, zoom: part(k0.zoom, k1.zoom), x: part(k0.x, k1.x), y: part(k0.y, k1.y), ease: 'smooth' }, ...after], how: `going ${Math.round(share * 100)}% of the way, as far as a camera moves in its ${k1.atMs - k0.atMs} ms` });
  }
  // Or, where it moves plainly elsewhere, the shot cuts straight there: a cut in (or out, or across) as an editor would
  // make, rather than a slide just after a cut that kept the framing.
  if (plainChange(k0, k1)) out.push({ keys: [{ ...keys[0]!, zoom: k1.zoom, x: k1.x, y: k1.y }, ...(k2 ? [k1] : []), ...after], how: `cut straight to the framing it moved to: the shot opens on it, a plain change of framing at the cut (${cutWay(k0, k1)})`, cut: true });
  // Else the move goes: the camera holds the framing it opened on until its next move (or the shot's end).
  out.push({ keys: [...held, k0, ...(k2 ? [{ ...k0, atMs: k1.atMs, ease: 'smooth' as const }] : []), ...after], how: 'left out: the camera holds the framing it opened on' });
  return out;
}

/** What a plain change of framing is, as an editor names it. */
const cutWay = (a: CameraPose, b: CameraPose): string => (b.zoom / a.zoom >= 1.1 ? 'a cut in' : a.zoom / b.zoom >= 1.1 ? 'a cut out' : 'a cut across');

/** What is left of a camera's faults at a camera's pace: breaths, and whether its first move is still too fast after the cut. */
export interface PaceLeft {
  breaths: number;
  opening: boolean;
}

/** Where the camera is at a shot's last moment. */
const endOf = (keys: readonly StageCameraKey[], sceneMs: number): CameraPose => cameraAt(keys, Math.max(0, sceneMs - 1));

/** The camera steadied (steadyCamera): its keys, a note for each change, what is left, and whether it still opens on the last shot's framing (false: it now cuts in, or out, from it). */
export interface Steadied {
  keys: StageCameraKey[];
  notes: string[];
  left: PaceLeft;
  opened: boolean;
}

/**
 * The camera at a camera's pace (KI-825): no breaths, and (where the shot opens on the last one's framing of its place,
 * `opened`) a first move no faster than `paceMs` of its size. Each round takes the change that leaves the fewest faults
 * (paceFaults) of every way to fix any of them (openingFixes, breathFixes, in that order for a tie), among those `check`
 * (the caller's test of the shot with those keys) accepts: so a breath that the carried opening starts is skipped with
 * it, rather than held and still too fast. What no change mends is left (`left`). Where the next shot of the place runs
 * on from the framing this one ends on (`keepEnd`), a change that keeps that framing goes before one that moves it, for
 * as few faults (KI-853: story 1's SH093 steadied by staying on the framing it turned at left SH094, which ran on from
 * it, a 27% move to make in its first second).
 * A shot that cuts in or out from the last one's framing of its place (`cut`, continuousFraming, KI-854) is `opened`
 * as well: its first move set off from a framing the cut chose, and story 1's SH004, cut out 1.4 times, then pushed 28%
 * back in within 1.5 s. Its opening stays the cut's: no fix cuts it straight to the framing it moves to, which the cut
 * did not measure against the last shot's.
 */
export function steadyCamera(keys: readonly StageCameraKey[], sceneMs: number, opened: boolean, check: (keys: StageCameraKey[]) => boolean, keepEnd = false, cut = false): Steadied {
  let now = [...keys];
  let open = opened;
  const notes: string[] = [];
  for (let guard = 0; guard < 8; guard++) {
    const faults = paceFaults(now, open);
    if (!faults) break;
    const tries: { keys: StageCameraKey[]; note: string; faults: number; open: boolean }[] = [];
    if (open && !openingKeepsPace(now)) {
      const i = firstMove(now);
      const size = moveSize(now[i - 1]!, now[i]!);
      const [fromMs, toMs] = moveSpan(now, i);
      const opens = cut ? "cuts in or out from the last shot's framing of this place" : "opens on the last shot's framing of this place";
      for (const f of openingFixes(now, sceneMs)) {
        if (cut && f.cut) continue;
        tries.push({ keys: f.keys, note: `${opens}, then moved ${pct(size)} of the frame in ${toMs - fromMs} ms, a jump a few frames after the cut: its first move ${f.how} (KI-825${cut ? ', KI-854' : ''})`, faults: paceFaults(f.keys, open && !f.cut), open: open && !f.cut });
      }
    }
    for (const br of breaths(now)) {
      for (const f of breathFixes(now, br, sceneMs)) tries.push({ keys: f.keys, note: `the camera moved ${way(br.a.change)} ${pct(br.a.change)} and straight ${back(br.a.change)} ${pct(br.b.change)} with ${Math.max(0, br.holdMs)} ms between, which reads as the picture breathing: ${f.how} (KI-825)`, faults: paceFaults(f.keys, open), open });
    }
    const end = endOf(now, sceneMs);
    const moves = (k: StageCameraKey[]) => (keepEnd && moveSize(endOf(k, sceneMs), end) >= CAMERA_PACE.sameZoom ? 1 : 0);
    const fix = tries
      .filter((t) => t.faults < faults)
      .map((t, order) => ({ ...t, order, moves: moves(t.keys) }))
      .sort((p, q) => p.faults - q.faults || p.moves - q.moves || p.order - q.order)
      .find((t) => check(t.keys));
    if (!fix) break;
    notes.push(fix.note);
    now = fix.keys;
    open = fix.open;
  }
  return { keys: now, notes, left: { breaths: breaths(now).length, opening: open && !openingKeepsPace(now) }, opened: open };
}
