import type { RenderStageParams, StageProp } from '@docengine/core';
import { propMirroredAt } from '@docengine/render';
import { propBox } from './captions.ts';
import type { DrawnFill } from './closeups.ts';
import { thingName, type AboutScene } from './framed.ts';
import type { SpriteAspect } from './motion.ts';
import { largeKindsMentioned } from './place-words.ts';
import { VEHICLE_KINDS } from './places.ts';
import { flies, isInsertCard } from './rules.ts';
import type { StageWord } from './types.ts';

/**
 * A thing the words put inside a vehicle (INSIDE-1, KI-848).
 *
 * Story 1's words over SH084 are "Left inside were a GPS and zip ties": the robbers' abandoned helicopter, a GPS unit
 * and a bundle of zip ties on its seat. The choreographer set the GPS and the zip ties down on the grass beside it,
 * and the later shots of the forest edge kept them there (SH085; SH088, "the route left on board"). Nothing read
 * "inside": a thing at rest is set on the floor or on a table (surfaces.ts), and a vehicle is neither. The hand-made
 * cut (CUT-1) ringed the helicopter's cabin and showed the GPS large in a circle beside it.
 *
 * - A thing is inside a vehicle in a shot (aboardIn) where the shot stages the vehicle (a prop whose drawing is one:
 *   PlacesOf.vehicles) and the thing at rest (not moving, not riding a shape, not a piece of the set, not flying, not a
 *   large object itself), and its own name puts it there ("GPS unit on the seat", "bag in the boot", "map on the
 *   dashboard", "crate in the cargo hold", "parcel on board"), or a sentence heard over the shot names it and says so
 *   ("Left inside were a GPS and zip ties", "the cash was in the van"; in the clause that names it, unless the
 *   sentence names the vehicle: not "The guards went inside, leaving the GPS by the door"), or it was inside that vehicle in an earlier
 *   shot of the place. "Inside" is the vehicle's when nothing follows it, or a vehicle does: "inside the hangar" is a
 *   place. Where the words name the vehicle's kind ("in the van") it is a vehicle of that kind, else the one nearest it.
 * - Such a thing is not drawn on the stage (it is inside, out of sight), and where it is the first thing a shot names,
 *   its close-up (closeups.ts) rings the vehicle's body where its drawing is densest (its cabin: cabinOf) and shows the
 *   thing large in the circle, as the hand-made cut did. Only where the shot is as good as before in all else; where
 *   it is not, the thing is left where it was staged, and the continuity check counts it (ABOARD).
 */

/** The parts of a vehicle a thing is put in or on ("the back seat", "the boot", "the cargo hold"). */
const PART =
  "(?:(?:back|front|rear|passenger|driver'?s?|pilot'?s?|co-?pilot'?s?)\\s+)?(?:seats?|cabin|cockpit|boot|trunk|dashboard|glove\\s*box|glove\\s+compartment|footwell|cargo\\s+(?:hold|bay|area)|hold|luggage\\s+(?:rack|compartment))";
/** A word before a noun ("the", "its"). */
const DET = '(?:the|a|an|its|their|his|her|our|your|this|that|one)';
/** In or on a part of a vehicle: "on the seat", "in the helicopter's cabin", "under the back seat" (never "on hold"). */
const AT_PART = new RegExp(`\\b(?:in|inside|on|onto|into|under|beneath|behind|across)\\s+${DET}\\s+(?:[\\w'’-]+\\s+){0,2}?${PART}\\b`, 'i');
/** On board. */
const BOARD = /\b(?:aboard|on[\s-]?board)\b/i;
/** In or into something: the words that follow say whether it is a vehicle. */
const IN = /\b(inside|in|into|within)\b/gi;

/** Whether a text puts something inside a vehicle (see the file's comment): the words that say so, and the kind of vehicle they name (null: none). */
export function saysAboard(text: string): { words: string; kind: string | null } | null {
  const t = text.replace(/[’]/g, "'");
  const part = AT_PART.exec(t);
  const vehicleIn = (phrase: string) => [...largeKindsMentioned(phrase)].find((k) => VEHICLE_KINDS.has(k)) ?? null;
  if (part) return { words: part[0].trim(), kind: vehicleIn(part[0]) };
  const board = BOARD.exec(t);
  if (board) return { words: board[0], kind: null };
  for (const m of t.matchAll(IN)) {
    const rest = t.slice(m.index + m[0].length).split(/[,.;:!?]/)[0] ?? '';
    const det = new RegExp(`^\\s+(?:of\\s+)?${DET}\\b`, 'i').exec(rest);
    if (det) {
      // "in the van", "inside the helicopter's cabin": what follows is a vehicle; "inside the hangar" is a place.
      const phrase = rest.slice(0, det[0].length + 40).split(/\b(?:and|or|with|while|when|where|which|that|who|but|beside|by|near|next|behind|under|at|from|to|outside|over|for)\b/i)[0]!;
      const kind = vehicleIn(phrase);
      if (kind) return { words: `${m[0]}${phrase}`.trim(), kind };
      continue;
    }
    // A bare "inside" ("Left inside were…", "inside it") is the vehicle the shot shows; a bare "in" says nothing ("in 2004").
    if (m[0].toLowerCase() === 'inside') return { words: m[0], kind: null };
  }
  return null;
}

/** A clause of a sentence: cut at a comma, semicolon, colon or dash. */
const CLAUSE = /\s*[,;:]\s+|\s+[-–—]+\s+/;

/**
 * Whether a sentence puts a thing inside a vehicle: it names the thing and the vehicle's kind and says so ("The cash
 * was in the van"), or it says so in the clause that names the thing ("Left inside were a GPS and zip ties"; not
 * "The guards went inside, leaving the GPS by the door").
 */
function saysOf(sentence: string, sprite: string, named: AboardOptions['named']): ReturnType<typeof saysAboard> {
  if (!named(sprite, sentence)) return null;
  const whole = saysAboard(sentence);
  if (!whole) return null;
  if (whole.kind) return whole;
  for (const clause of sentence.split(CLAUSE)) {
    if (!named(sprite, clause)) continue;
    const said = saysAboard(clause);
    if (said) return said;
  }
  return null;
}

/** A thing inside a vehicle in a shot: its place in the shot's props, the vehicle's, and what says so. */
export interface AboardThing {
  n: number;
  vehicle: number;
  /** Its own name, a sentence heard over the shot, or an earlier shot of the place. */
  by: 'name' | 'words' | 'before';
  words: string;
}

export interface AboardOptions {
  /** Each vehicle's drawing → its kind (PlacesOf.vehicles). */
  vehicles: ReadonlyMap<string, string>;
  /** The large objects' drawings: never a thing put in one. */
  large?: ReadonlySet<string> | undefined;
  /** The sentences heard over the shot (sentencesOver). */
  sentences?: readonly string[] | undefined;
  /** Whether a text names a thing (closeups.ts namedIn: a word of its name). */
  named: (sprite: string, text: string) => boolean;
  /** What was inside which vehicle in an earlier shot of the place: a thing's drawing → the vehicle's. */
  before?: ReadonlyMap<string, string> | undefined;
}

/** The things a shot puts inside a vehicle it stages (see the file's comment), in the order of its props. */
export function aboardIn(p: RenderStageParams, o: AboardOptions): AboardThing[] {
  if (isInsertCard(p)) return [];
  const vehicles = p.props.flatMap((q, k) => (o.vehicles.has(q.sprite) && q.attachTo === undefined && !q.piece ? [{ q, k }] : []));
  if (!vehicles.length) return [];
  const out: AboardThing[] = [];
  p.props.forEach((q, n) => {
    if (o.vehicles.has(q.sprite) || o.large?.has(q.sprite) || q.attachTo !== undefined || q.piece || flies(q) || (q.placement ?? 'rests') !== 'rests') return;
    const own = saysAboard(thingName(q.sprite));
    const sentence = own ? undefined : o.sentences?.find((s) => saysOf(s, q.sprite, o.named));
    const said = own ?? (sentence ? saysOf(sentence, q.sprite, o.named) : null);
    const was = said ? undefined : o.before?.get(q.sprite);
    if (!said && !was) return;
    const pool = vehicles.filter(({ q: v }) => (was ? v.sprite === was : !said!.kind || o.vehicles.get(v.sprite) === said!.kind));
    const x = q.keys[q.keys.length - 1]!.x;
    const near = pool.sort((a, b) => Math.abs(a.q.keys[a.q.keys.length - 1]!.x - x) - Math.abs(b.q.keys[b.q.keys.length - 1]!.x - x))[0];
    if (!near) return;
    out.push({ n, vehicle: near.k, by: own ? 'name' : said ? 'words' : 'before', words: said ? (own ? said.words : sentence!) : 'an earlier shot of the place' });
  });
  return out;
}

/**
 * The sentences heard over each scene, by its id: the narration as the script writes it, cut at each full stop,
 * question or exclamation mark and semicolon, each sentence in every scene over which a word of it is heard (by the
 * word's middle, as closeups.ts heardOver): "Left inside were a GPS and zip ties." is heard over both shots it spans.
 * A scene over which none is heard is absent.
 */
export function sentencesOver(scenes: readonly AboutScene[], words: readonly StageWord[]): Map<string, string[]> {
  const sentences: { text: string; mids: number[] }[] = [];
  let open: { words: string[]; mids: number[] } = { words: [], mids: [] };
  for (const w of [...words].sort((a, b) => a.startMs - b.startMs)) {
    const t = (w.written ?? w.text).trim();
    if (!t) continue;
    open.words.push(t);
    open.mids.push((w.startMs + w.endMs) / 2);
    if (/[.!?;]["'’”)]*$/.test(t)) {
      sentences.push({ text: open.words.join(' '), mids: open.mids });
      open = { words: [], mids: [] };
    }
  }
  if (open.words.length) sentences.push({ text: open.words.join(' '), mids: open.mids });
  const out = new Map<string, string[]>();
  for (const s of scenes) {
    const heard = sentences.filter((x) => x.mids.some((m) => m >= s.startMs && m < s.endMs)).map((x) => x.text);
    if (heard.length) out.set(s.id, heard);
  }
  return out;
}

/** The window a vehicle's cabin is looked for in: this many cells each way round a cell of its drawing's grid. */
const CABIN_REACH = 3;
/** Windows within this much of the densest are as dense: the one nearest the middle of the drawing's mass is taken. */
const CABIN_SLACK = 0.02;

/**
 * Where in a vehicle's drawing a thing inside it is (its cabin, its body): the middle of the densest window of its
 * drawing's grid, the one nearest the middle of the drawing's mass where several are as dense, as shares of the
 * drawing's width and height from its top left (as drawn, not mirrored). The middle of the drawing where none was read.
 */
export function cabinOf(fill: DrawnFill | undefined): { u: number; v: number } {
  if (!fill || fill.total <= 0) return { u: 0.5, v: 0.5 };
  const at = (c: number, r: number) => (c < 0 || r < 0 || c >= fill.cols || r >= fill.rows ? 0 : (fill.cells[r * fill.cols + c] ?? 0));
  let mu = 0;
  let mv = 0;
  for (let r = 0; r < fill.rows; r++) {
    for (let c = 0; c < fill.cols; c++) {
      mu += at(c, r) * (c + 0.5);
      mv += at(c, r) * (r + 0.5);
    }
  }
  mu /= fill.total;
  mv /= fill.total;
  const windows: { s: number; c: number; r: number }[] = [];
  for (let r = 0; r < fill.rows; r++) {
    for (let c = 0; c < fill.cols; c++) {
      let s = 0;
      for (let dr = -CABIN_REACH; dr <= CABIN_REACH; dr++) for (let dc = -CABIN_REACH; dc <= CABIN_REACH; dc++) s += at(c + dc, r + dr);
      windows.push({ s: s / (2 * CABIN_REACH + 1) ** 2, c, r });
    }
  }
  const most = Math.max(...windows.map((w) => w.s));
  const best = windows.filter((w) => w.s >= most - CABIN_SLACK).sort((a, b) => Math.hypot(a.c + 0.5 - mu, a.r + 0.5 - mv) - Math.hypot(b.c + 0.5 - mu, b.r + 0.5 - mv))[0]!;
  return { u: (best.c + 0.5) / fill.cols, v: (best.r + 0.5) / fill.rows };
}

const round4 = (v: number) => Math.round(v * 10_000) / 10_000;

/**
 * The thing staged where it is inside the vehicle (its cabin, as cabinOf has it): the vehicle's keys, moved to that
 * spot, drawn over it. For its close-up's ring only (closeups.ts): the stage never draws it. Null where the vehicle
 * flies, turns round or is tilted (the spot would not follow it).
 */
export function stowedAt(thing: StageProp, vehicle: StageProp, cabin: { u: number; v: number }, aspect?: SpriteAspect): StageProp | null {
  if (flies(vehicle) || (vehicle.turns?.length ?? 0) > 0 || vehicle.keys.some((k) => Math.abs(k.rotation ?? 0) > 0.5)) return null;
  const box = propBox(vehicle, { x: 0, y: 0 }, aspect);
  const u = propMirroredAt(vehicle, 0) ? 1 - cabin.u : cabin.u;
  const dx = box.x0 + u * (box.x1 - box.x0);
  const dy = box.y0 + cabin.v * (box.y1 - box.y0);
  return {
    ...thing,
    keys: vehicle.keys.map((k) => ({ ...k, x: round4(k.x + dx * (k.scale ?? 1)), y: round4(k.y + dy * (k.scale ?? 1)) })),
    arc: vehicle.arc,
    landing: vehicle.landing ?? 'none',
    placement: 'rests',
    zIndex: Math.min(99, vehicle.zIndex + 1),
  };
}
