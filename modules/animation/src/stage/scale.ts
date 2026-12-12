import type { RenderStageParams, StageProp } from '@docengine/core';
import { withArticle } from '../visual-policy.ts';
import type { SpriteAspect } from './motion.ts';
import { FLOOR_Y, FRAME_ASPECT, flies } from './rules.ts';
import { spritePath, type CastPlan } from './types.ts';

/**
 * Real-world scale (PILOT-FIX-5a). Story 1's third render drew every car as a toy beside the people: the library's
 * one car picture was a prop planned for a shot with nobody in it, so code gave it the default size of a hand-held
 * object (0.2 of a person, 0.11 of the frame), and every prop was capped at hand size (0.3 of the frame). Nothing
 * told the art director how big a vehicle is, and nothing told the look judge to look.
 *
 * On the cut-out cartoon without a guide (Say What?), a vehicle or another large object is now known by what its name
 * or description calls it, and it stands at its real height against an adult under its own cap, above the hand-held
 * one: a car 0.8, a van 1.1, a bus or lorry 1.6, a helicopter 1.5, a bicycle or motorbike 0.6, a cart 0.6. It always
 * rests on the floor or the ground (never on a table, never carried or thrown) and is drawn behind the people, never in
 * front of their faces. The one thing a large object does off the ground is fly, where it is an aircraft and its set
 * shows open sky (KI-802, flight.ts): everything here leaves a prop placed in the air alone.
 *
 * The cast library keeps no size for a prop (CastProp has no column for one, and its JSON columns hold the sprite's
 * box and its QA), so a size cannot travel with a reused prop without a migration. Its kind does: a library prop is
 * sized by what its own name and description call it, the same in every render that reuses it.
 */

/** The tallest a large object may be, as a share of the frame's height (a bus or a lorry, 1.6 of a person, fits under it). */
export const MAX_LARGE_PROP_HEIGHT = 0.9;

/**
 * Added to the render's checkpoint version on the cut-out cartoon without a guide: the art director's sizes for large
 * objects and the look judge's scale check changed its prompts, so saved answers without them are not reused. Every
 * other channel's prompts and version are as they were. 2: a "vehicle" is car-sized, and the contact-sheet review
 * checks each prop against its name on a props sheet of its own. 3 (KI-802): an aircraft may be staged in flight
 * (placement "flies"), the art director casts it for the shots that show it in the air and keeps a vehicle the story
 * moves out of its set's picture, the judge takes one in the open sky as flying, and the review says which way it faces.
 */
export const SCALE_PROMPT_SUFFIX = 'scale-3';

export interface LargeKind {
  /** What it is, in a word or two ("car", "bus or lorry"). */
  kind: string;
  /** Its height against an adult's. */
  size: number;
}

/**
 * The large kinds, each with the words that name it as the last word of a name (a plural too), and the makes or
 * models that name one without saying what it is (`models`). Earlier entries win: a "pickup truck" is a van and a
 * "hand truck" a cart before any truck is a lorry; an "air ambulance" is a helicopter. A "vehicle" (`general`) is
 * car-sized where nothing else says what it is ("a getaway vehicle", "a police vehicle"); a later text that does wins
 * ("Getaway vehicle", then "a white transit van", is a van). "Vehicle keys" and a "vehicle registration" stay small.
 */
/** The words before "balloon" that make it one people ride in or moor over a town, never a toy (the head's own small words would call it one). */
const BIG_BALLOON = 'hot air|montgolfier|barrage|observation|passenger';

const KINDS: readonly (LargeKind & { words: string; models?: string; general?: string })[] = [
  { kind: 'helicopter', size: 1.5, words: 'helicopters?|gyrocopters?|autogyros?|air ambulances?', models: 'jet ?rangers?|long ?rangers?' },
  { kind: 'aeroplane', size: 1.6, words: "aeroplanes?|airplanes?|aircraft|airliners?|biplanes?|monoplanes?|triplanes?|seaplanes?|jetliners?|(?:fighter|private|jumbo|passenger|business|cargo|military|executive) jets?|(?<!(?:carpenter'?s?|hand|block|jack|smoothing|wood|bench) )planes?" },
  { kind: 'airship', size: 1.6, words: 'airships?|zeppelins?|blimps?|dirigibles?' },
  { kind: 'hot-air balloon', size: 1.6, words: `(?:${BIG_BALLOON}) balloons?|montgolfieres?` },
  { kind: 'van', size: 1.1, words: 'vans?|minivans?|minibus(?:es)?|camper ?vans?|campers?|ambulances?|pick ?ups?(?: trucks?)?|fork ?lifts?(?: trucks?)?' },
  { kind: 'cart', size: 0.6, words: 'carts?|handcarts?|pushcarts?|wheelbarrows?|trolleys?|(?<!station )wagons?|prams?|pushchairs?|strollers?|buggy|buggies|(?:hand|sack) trucks?' },
  { kind: 'bus or lorry', size: 1.6, words: 'bus(?:es)?|coach(?:es)?|double ?deckers?|trams?|trolleybus(?:es)?|lorry|lorries|trucks?|tractors?|fire engines?|bulldozers?|diggers?|excavators?|trains?|locomotives?|motorhomes?|stagecoach(?:es)?' },
  { kind: 'car', size: 0.8, words: 'cars?|automobiles?|sedans?|hatchbacks?|coupes?|suvs?|jeeps?|taxis?|taxicabs?|limousines?|limos?|4x4s?|station wagons?', general: 'vehicles?' },
  { kind: 'motorbike', size: 0.6, words: 'motorbikes?|motorcycles?|mopeds?|scooters?' },
  { kind: 'bicycle', size: 0.6, words: 'bicycles?|bikes?|tricycles?' },
  { kind: 'boat', size: 0.6, words: '(?<!(?:gravy|sauce) )boats?|rowboats?|dinghy|dinghies|canoes?|kayaks?|rafts?' },
  { kind: 'ship', size: 1.6, words: 'ships?|ferry|ferries|yachts?|trawlers?|tugboats?|submarines?' },
  { kind: 'wardrobe', size: 1.1, words: 'wardrobes?|cupboards?|bookcases?|bookshelf|bookshelves|grandfather clocks?|fridges?|refrigerators?|freezers?|vending machines?|cash machines?|atms?|(?:tele)?phone (?:box|boxes|booths?)' },
  { kind: 'piano', size: 0.7, words: 'pianos?' },
  { kind: 'chair', size: 0.5, words: 'chairs?|armchairs?|wheelchairs?|sofas?|couch(?:es)?|settees?' },
  { kind: 'table', size: 0.45, words: 'tables?|desks?|workbench(?:es)?' },
];

const KIND_PATTERNS = KINDS.map((k) => ({
  kind: k.kind,
  size: k.size,
  re: new RegExp(`(?:^| )(?:${[k.words, k.models, k.general].filter(Boolean).join('|')})$`),
  model: k.models ? new RegExp(`(?:^| )(?:${k.models})$`) : null,
  general: k.general ? new RegExp(`(?:^| )(?:${k.general})$`) : null,
}));

/**
 * Words in what a name is about that make it a small thing: a toy car, a paper boat, a car-shaped cake. Only its head
 * is read for them, so "a car with a logo on the door" or "a car full of paper" is still a car; "model" is not one of
 * them ("a late-model sedan" is a car). A balloon is one unless it is the kind people ride in (BIG_BALLOON).
 */
const SMALL_HEAD =
  /\b(?:toys?|toy ?like|scale models?|miniatures?|replicas?|cut ?outs?|cardboard|paper|origami|key ?rings?|badges?|stickers?|drawings?|pictures?|photos?|photographs?|posters?|paintings?|prints?|icons?|logos?|figurines?|ornaments?|matchbox|die ?cast|remote ?control(?:led)?|wind ?up|lego|tiny|cakes?|shaped|(?<!(?:hot air|gas|montgolfier|barrage|observation|passenger) )balloons?|inflatable|souvenirs?|magnets?|maps?|diagrams?|sketch(?:es)?)\b/;
/** A small copy of one, said anywhere in the first clause: a model of a bus, a ship in a bottle, a photo of the car. */
const SMALL_COPY = /\b(?:in an? (?:glass )?bottle|(?:models?|replicas?|miniatures?|toys?|pictures?|photos?|photographs?|drawings?|paintings?|posters?|maps?|diagrams?|sketch(?:es)?) of)\b/;

/** Where the thing a name is about ends: its first clause, then the words that start what it is with, on, in or near. */
const CLAUSE_END = /[.;:,()[\]!?"\u201c\u201d]/;
const HEAD_END =
  /\b(?:with|of|on|in|at|from|for|by|near|under|beside|behind|inside|outside|across|along|against|into|onto|over|through|holding|carrying|full|filled|loaded|and|or|that|which|where|while|whose|as|to|like|than)\b/;

/** Lower case, accents, possessives and hyphens gone, a spaced dash made a comma (it ends a clause). */
const plain = (text: string) =>
  text
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\s[-\u2013\u2014]+\s/g, ', ')
    .replace(/['\u2019]s\b/g, '')
    .replace(/-/g, ' ')
    .replace(/[^a-z0-9 .;:,()[\]!?"\u201c\u201d]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

/** The words a name or a description is about: its first clause up to "with", "of", "on"…, without trailing participles ("parked", "lying"). */
function headOf(clause: string): string {
  const words = clause.split(HEAD_END)[0]!.trim().split(' ').filter(Boolean);
  while (words.length > 1 && /(?:ed|ing)$/.test(words[words.length - 1]!)) words.pop();
  return words.join(' ');
}

/**
 * The large kind a prop is, by what its words call it: the first of the texts (a name, then a description) whose
 * first clause is about a vehicle or another large object ("the abandoned Bell 206 JetRanger", "a dark blue estate
 * car parked by the fence"). Null for a hand-held object, a part of one ("car keys", "a bus ticket", "a helicopter's
 * rotor blade"), a thing near one ("a GPS unit from the getaway car") and a small copy of one ("a toy car", "a model
 * of a bus", "a ship in a bottle"): a text that calls it small ends the search.
 */
export function largeKindOf(...texts: (string | null | undefined)[]): LargeKind | null {
  const d = decisive(texts);
  return d ? { kind: d.hit.kind, size: d.hit.size } : null;
}

/**
 * What a large prop is drawn as, in the plain word, where its words give only a make or a model: "the abandoned Bell
 * 206 JetRanger" is a helicopter (painted from those words alone, it came out a car), so a redraw of it is told so.
 * Null where its words say what it is (a fridge, an estate car), and for anything that is no large object.
 */
export function drawnAsOf(...texts: (string | null | undefined)[]): string | null {
  const d = decisive(texts);
  return d?.hit.model?.test(d.head) ? d.hit.kind : null;
}

/**
 * The first text that decides (largeKindOf): the large kind its head names, with that head; null where it calls it
 * small or none does. A head that names only a "vehicle" decides where no later text names what it is.
 */
function decisive(texts: readonly (string | null | undefined)[]): { hit: (typeof KIND_PATTERNS)[number]; head: string } | null {
  let general: { hit: (typeof KIND_PATTERNS)[number]; head: string } | null = null;
  for (const text of texts) {
    const clause = plain(text ?? '').split(CLAUSE_END)[0]!.trim();
    if (!clause) continue;
    const head = headOf(clause);
    if (SMALL_COPY.test(clause) || SMALL_HEAD.test(head)) return null;
    const hit = KIND_PATTERNS.find((k) => k.re.test(head));
    if (hit?.general?.test(head)) general ??= { hit, head };
    else if (hit) return { hit, head };
  }
  return general;
}

/**
 * What the contact-sheet review's redraw of a large prop is told it is (PILOT-FIX-5a): its picture is painted from its
 * description alone, which may name only a make or a model, so the redraw is given its name and, for a make or a
 * model, the plain word (`the object is "The abandoned Bell 206 JetRanger", a helicopter`). Null for anything that is
 * no large object.
 */
export function largePropNote(name: string, description: string): string | null {
  if (!largeKindOf(name, description)) return null;
  const as = drawnAsOf(name, description);
  return `the object is "${name.trim()}"${as ? `, ${withArticle(as)}` : ''}`;
}

/** The sprites of a plan's large objects (a vehicle, a big piece of furniture): they stand on the floor, behind the people. */
export function largeSprites(plan: Pick<CastPlan, 'props'> | null | undefined): Set<string> {
  return new Set((plan?.props ?? []).filter((p) => p.large).map((p) => spritePath.prop(p.key)));
}

/** A scene's large objects (their sprites) and the tallest they may be (a share of the frame). */
export interface LargeProps {
  sprites: ReadonlySet<string>;
  maxHeight: number;
}

const round3 = (v: number) => Math.round(v * 1000) / 1000;

/**
 * A large object on the floor: every key with its bottom on the floor line, upright and at its full size (no key
 * scales it down), no arc and no bounce, and drawn behind the people (they stand in front of it, so it never covers a
 * face). A resting one stands where its last key puts it from its first key's time; one on the move drives or is
 * pushed along the ground (never dropped, thrown or carried).
 */
export function onTheFloor(prop: StageProp, floorY: number = FLOOR_Y): StageProp {
  const y = round3(floorY - prop.height / 2);
  const last = prop.keys[prop.keys.length - 1]!;
  const path = (prop.placement ?? 'rests') === 'rests' ? [last] : prop.keys;
  const moves = path.some((k) => Math.abs(k.x - path[0]!.x) > 0.001);
  const keys = moves ? path.map((k) => ({ atMs: k.atMs, x: k.x, y, rotation: 0 })) : [{ atMs: prop.keys[0]!.atMs, x: last.x, y, rotation: 0 }];
  // Never carried on a plank or a scale pan (attachTo), never bouncing in.
  return { id: prop.id, sprite: prop.sprite, height: prop.height, keys, arc: 0, ...(moves ? { landing: 'none' as const } : {}), zIndex: Math.min(prop.zIndex, 9), placement: moves ? 'moves' : 'rests' };
}

/** The gap kept between two large objects standing side by side, as a share of the frame's width. */
export const LARGE_GAP = 0.02;
/** How far two large objects may reach into each other before they count as one standing over the other (a share of the frame's width). */
const LARGE_TOUCH = 0.01;

/** Where a large object stands still the whole shot (its one key's x), or null for one on the move. */
const standingAt = (prop: StageProp): number | null => (prop.keys.every((k) => Math.abs(k.x - prop.keys[0]!.x) < 1e-6) ? prop.keys[0]!.x : null);

/**
 * Large objects side by side (SYS-1). All large objects stand on the one floor line, so two of them reaching into each
 * other stand in each other: render 4's two police helicopters, one drawing used twice 0.07 of the frame apart at
 * Sörentorp (SH018) and in the depot's yard (SH019, SH020, SH024), were drawn as one helicopter with two rotor masts
 * and two tails. Where any two of a shot's resting large objects overlap, or one of them stands left of `from` (the
 * right edge of the narrator's corner, which would otherwise move it into the next one), all of them are stood side by
 * side, a small gap between each, left to right as the plan put them, the row centred where the plan centred them and
 * kept between `from` and the frame's right edge; where that cannot hold them all side by side, the plan's last ones
 * are left out (the plan names the one that matters first), as the camera framing its people would show no more than
 * a sliver of them. One on the move (a car driving off) or in the air (KI-802) is left as it is. Each change is noted.
 */
export function largeApart(p: RenderStageParams, aspect: SpriteAspect, large: Pick<LargeProps, 'sprites'>, from = 0): { params: RenderStageParams; notes: string[] } {
  const width = (prop: StageProp) => (prop.height * (aspect(prop.sprite) ?? 1)) / FRAME_ASPECT;
  const resting = p.props.flatMap((prop, order) => {
    const x = large.sprites.has(prop.sprite) && !prop.piece && prop.attachTo === undefined && !flies(prop) ? standingAt(prop) : null;
    return x === null ? [] : [{ prop, order, x, w: width(prop) }];
  });
  if (resting.length < 2) return { params: p, notes: [] };
  const byX = [...resting].sort((a, b) => a.x - b.x || a.order - b.order);
  const overlapping = byX.some((a, i) => byX.slice(i + 1).some((b) => Math.min(a.x + a.w / 2, b.x + b.w / 2) - Math.max(a.x - a.w / 2, b.x - b.w / 2) > LARGE_TOUCH));
  const cornered = byX.some((r) => r.x - r.w / 2 < from - 1e-6);
  if (!overlapping && !cornered) return { params: p, notes: [] };
  const notes: string[] = [];
  // As many as the room right of the corner holds side by side, the plan's first ones.
  const room = 1 - from;
  const kept = [...resting].sort((a, b) => a.order - b.order);
  const rowWidth = (row: readonly { w: number }[]) => row.reduce((sum, r) => sum + r.w, 0) + LARGE_GAP * (row.length - 1);
  while (kept.length > 1 && rowWidth(kept) > room + 1e-9) {
    const out = kept.pop()!;
    notes.push(`prop ${out.prop.id} left out: no room in the frame beside the other large ${kept.length === 1 ? 'object' : 'objects'} (${kept.map((k) => k.prop.id).join(', ')}) for it to stand clear of them${from > 0 ? " and of the narrator's corner" : ''} (two large objects never stand in each other)`);
  }
  const row = kept.sort((a, b) => a.x - b.x || a.order - b.order);
  const total = rowWidth(row);
  const centre = row.reduce((sum, r) => sum + r.x, 0) / row.length;
  // One alone too wide for the room right of the corner stays where the plan put it (the corner's clearing moves it).
  if (row.length === 1 && total > room + 1e-9) {
    const props = p.props.filter((prop) => prop === row[0]!.prop || !resting.some((r) => r.prop === prop));
    return { params: { ...p, props }, notes };
  }
  const left = Math.min(Math.max(centre - total / 2, from), Math.max(from, 1 - total));
  const xs = new Map<string, number>();
  let at = left;
  for (const r of row) {
    xs.set(r.prop.id, Math.round((at + r.w / 2) * 1000) / 1000);
    at += r.w + LARGE_GAP;
  }
  const outIds = new Set(resting.filter((r) => !xs.has(r.prop.id)).map((r) => r.prop.id));
  const props = p.props
    .filter((prop) => !outIds.has(prop.id))
    .map((prop) => {
      const x = xs.get(prop.id);
      if (x === undefined || Math.abs(x - prop.keys[0]!.x) < 1e-6) return prop;
      notes.push(`prop ${prop.id} moved from x ${Math.round(prop.keys[0]!.x * 1000) / 1000} to ${x}: large objects stand side by side, never in each other`);
      return { ...prop, keys: prop.keys.map((k) => ({ ...k, x })) };
    });
  return { params: { ...p, props }, notes };
}
