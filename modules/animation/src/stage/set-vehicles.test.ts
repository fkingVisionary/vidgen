import type { RenderStageParams } from '@docengine/core';
import { describe, expect, it } from 'vitest';
import { vehicleKindOf, vehiclesThatFit } from './places.ts';
import { largeKindsMentioned, largeKindsNamed, withoutLargeKinds } from './place-words.ts';
import { castKeyOf } from './plan.ts';
import { SET_BRIEF_CHARS, ownVehiclesNote, planBrief } from './prompts.ts';
import { largeKindOf, largeThingOf } from './scale.ts';
import type { ChoreographyOutput } from './schemas.ts';
import { inClearedSets, placesWith, setsCleared, setsDescribed, setsStaged, setsUndrawn, setsUnpainted, stillPainted, twinKeyOf } from './set-vehicles.ts';
import { spritePath, type CastIndex, type CastPlan } from './types.ts';

/**
 * KI-803: a place painted with the story's own vehicle in it. Story 1's library roof was painted from words with a
 * helicopter in them, so the robbers' helicopter stood on that roof in every shot of it (before it landed and after it
 * had gone), and the helicopter the story flies there was left out of every shot as a second of its kind.
 */

const ROOF = 'set-flat-depot-roof-with-the-glass';
const ROOF_WORDS = 'Flat depot roof with the glass pyramid in the middle above the atrium, helicopter to one side, early-morning colour wash';
const ROOF_BARE = 'Flat depot roof with the glass pyramid in the middle above the atrium, early-morning colour wash';
const TWIN = 'set-flat-depot-roof-with-the-glass-no-helicopter';
const HANGAR = 'set-myttinge-police-helicopter-hangar-as-a';
const HANGAR_WORDS = 'Myttinge police helicopter hangar as a flat cut-away stage: one big shut door, two helicopters inside, island horizon, city skyline far off';
/** The roof as story 1's art director described it: the place, without a word of the helicopter. */
const ROOF_PLANNED = 'The flat grey roof of a squat warm cream depot building with a reinforced glass pyramid in the middle, a cut-away of the atrium below down to a fifth-floor balcony, a road in front of the building, a small flat city skyline at the edge.';

type PlanSet = CastPlan['sets'][number];
type PlanProp = CastPlan['props'][number];
const HELI: PlanProp = { key: 'the-abandoned-bell-206-jetranger', name: 'The abandoned Bell 206 JetRanger', description: 'a single The abandoned Bell 206 JetRanger', reuse: true, sizeVsPerson: 1.5, large: true };
const VAN: PlanProp = { key: 'getaway-van', name: 'Getaway van', description: 'A white transit van with a dented door', reuse: false, sizeVsPerson: 1.1, large: true };
const HAMMER: PlanProp = { key: 'sledgehammer', name: 'Sledgehammer', description: 'A long-handled sledgehammer', reuse: true, sizeVsPerson: 0.6 };
const BOAT: PlanProp = { key: 'police-boat', name: 'Police boat', description: 'A grey police launch', reuse: false, sizeVsPerson: 1, large: true };
const LORRY: PlanProp = { key: 'the-lorry', name: 'The lorry', description: 'A green lorry with a canvas back', reuse: false, sizeVsPerson: 1.6, large: true };
const TRAIN: PlanProp = { key: 'the-night-train', name: 'The night train', description: 'A dark green steam train', reuse: false, sizeVsPerson: 1.6, large: true };
const ENGINE: PlanProp = { key: 'the-fire-engine', name: 'The fire engine', description: 'A red fire engine with a ladder', reuse: false, sizeVsPerson: 1.6, large: true };
const roof = (o: Partial<PlanSet> = {}): PlanSet => ({ key: ROOF, name: 'Depot roof', description: ROOF_PLANNED, reuse: true, shots: ['SH030', 'SH031'], ...o });
const hangar = (): PlanSet => ({ key: HANGAR, name: 'Police helicopter hangar', description: 'A wide low warm cream hangar with brick-red trim and one big sliding door.', reuse: true, shots: ['SH001'] });
const plan = (o: Partial<CastPlan> = {}): CastPlan => ({ source: 'ai', period: 'Sweden, 2009', characters: [], props: [HELI, HAMMER], sets: [roof(), hangar()], notes: ["the art director's note"], ...o });
const library = (more: CastIndex['sets'] = []): CastIndex => ({
  characters: [],
  props: [],
  sets: [{ key: ROOF, name: ROOF_WORDS, description: ROOF_WORDS }, { key: HANGAR, name: HANGAR_WORDS.slice(0, 120), description: HANGAR_WORDS }, ...more],
});
const lib = (...sets: CastIndex['sets']): CastIndex => ({ characters: [], props: [], sets });
const kinds = (...texts: string[]) => [...largeKindsNamed(...texts)].map(([kind, n]) => [kind, n.several]);
const NONE = { renamed: new Map(), cleared: new Map(), own: new Map(), origins: new Map(), asIs: new Map(), notes: [] };

describe("what a place's words say stands in its picture (KI-803)", () => {
  it('a phrase that names a vehicle names one standing there; several where the words say so', () => {
    expect(kinds(ROOF_WORDS)).toEqual([['helicopter', false]]);
    expect(largeKindsNamed(ROOF_WORDS).get('helicopter')).toEqual({ phrase: 'helicopter', several: false, thing: 'helicopter', mixed: false });
    expect(kinds('Roof with the broken pyramid pane and the idling helicopter, with a cutaway of the atrium and floors below; no staff')).toEqual([['helicopter', false]]);
    expect(kinds('A quiet lane behind the depot, a white van by the kerb, bins along the wall.')).toEqual([['van', false]]);
    // The hangar's helicopters are the place's own: a hangar without them is another place.
    expect(kinds(HANGAR_WORDS)).toEqual([['helicopter', true]]);
    expect(kinds('A street with parked cars along the kerb and a bus at the stop')).toEqual([
      ['car', true],
      ['bus or lorry', false],
    ]);
    expect(kinds('A row of vans outside the depot')).toEqual([['van', true]]);
    expect(kinds('A harbour with a fishing boat at the quay and a lorry on the dock')).toEqual([
      ['boat', false],
      ['bus or lorry', false],
    ]);
    // Each text in turn: several where any of them says so.
    expect(kinds('Depot roof', 'A flat roof, a helicopter to one side')).toEqual([['helicopter', false]]);
    expect(kinds('The roof with a helicopter', 'A flat roof, two helicopters by the pyramid')).toEqual([['helicopter', true]]);
  });

  it('standing there in plain words: beside another thing, parked, moving, where the words then say it is', () => {
    expect(kinds('A kiosk next to a parked van')).toEqual([['van', false]]);
    expect(kinds('A jetty with a rope tied to a boat')).toEqual([['boat', false]]);
    expect(kinds('A square with a fountain behind the tram')).toEqual([['bus or lorry', false]]);
    expect(kinds('A yard where a lorry is parked')).toEqual([]);
    expect(kinds('A lorry reversing into the loading bay')).toEqual([['bus or lorry', false]]);
    expect(kinds('A field with a plane flying overhead')).toEqual([['aeroplane', false]]);
    expect(kinds('A road & a bus')).toEqual([['bus or lorry', false]]);
    expect(kinds('A square with a fountain, in the middle a tram')).toEqual([['bus or lorry', false]]);
    // A full stop inside a sentence ends nothing.
    expect(kinds('A stop with the no. 7 bus at the kerb')).toEqual([['bus or lorry', false]]);
  });

  it('not what the place is for or without, a likeness, a trace, a small copy or a part of another name', () => {
    expect(kinds('hangar of Roslagens helikopterflyg in Norrtälje, empty painted spot and tow bar on the floor')).toEqual([]);
    expect(kinds('A car park behind the station, a painted spot for the helicopter, no van')).toEqual([]);
    expect(kinds('A field as big as a bus depot, the shadow of a helicopter on the grass')).toEqual([]);
    expect(kinds('A shelf with a model of a bus and a toy car')).toEqual([]);
    expect(kinds('A helicopter pad on the roof, empty of cars')).toEqual([]);
    expect(kinds(ROOF_PLANNED)).toEqual([]);
    // "Planes of colour" are surfaces; the plane on the runway is an aircraft.
    expect(kinds('Flat planes of colour behind a plane on the runway')).toEqual([['aeroplane', false]]);
  });

  it('not what the place is inside, part of or seen from, nor what the words say happens there', () => {
    for (const words of [
      'Inside the van, bare metal walls and a bench',
      'The deck of the ship at sea, coiled ropes, grey horizon',
      'Stockholm rooftops at night seen from the helicopter',
      'On board the ferry, rows of plastic seats and a grey sea through the windows',
      'The cockpit of the aeroplane, dials and two seats',
      'A street where a tram once ran',
      'A roof as the helicopter waits',
    ])
      expect(kinds(words), words).toEqual([]);
  });

  it('not where the words say it has gone, is kept out of the picture or is far off (the second review)', () => {
    for (const words of [
      // Gone, or not yet come: what follows "after", "before", "once", "minus", "until".
      'The depot roof after the helicopter left, glass pyramid in the middle',
      'The flat depot roof once the helicopter left, glass pyramid in the middle',
      'The depot roof minus the helicopter',
      'A quay after the ferry left, bollards and a crane',
      'A level crossing before the train comes',
      // Said after its name: not there, gone, away, out of the picture.
      'The flat depot roof at night, glass pyramid in the middle (the helicopter is not shown: it is a prop)',
      'The flat depot roof at night, glass pyramid in the middle; helicopter not visible',
      'Depot roof, the pyramid pane broken, the helicopter left',
      'The empty roof the helicopter left behind, glass pyramid in the middle',
      'Depot roof at dawn, the helicopter away',
      'The helipad, its helicopter out on a call',
      'Depot roof at dawn, the helicopter off on a job',
      'A depot yard, the van not there',
      'A depot yard, van just left',
      'A lay-by, the car is gone',
      'The flat depot roof with the glass pyramid, the helicopter left out',
      'The flat depot roof with the glass pyramid, helicopter omitted',
      'A quiet lane behind the depot, kerb and bins, the van parked elsewhere',
      'A quiet lane behind the depot, kerb and bins, van out of shot',
      'The flat depot roof, the helicopter no longer there',
      // Far off: far out, high up, on the horizon, in the distance.
      'A runway with the plane far off in the distance',
      'A runway, the plane too far off to see',
      'A cliff top with a ship far out at sea',
      'A cliff top, a ship on the horizon',
      'A hillside with a plane high in the sky',
      'A clifftop path above the bay with a ship in the distance',
      'A cliff top; far below, a boat',
      'In the distance a ship',
    ])
      expect(kinds(words), words).toEqual([]);
  });

  it('standing there all the same: near something, left there, setting off, off to one side, in the air over the place', () => {
    for (const [words, kind] of [
      ['A depot yard, a van parked not far from the gate', 'van'],
      ['A lane, a van left at the kerb', 'van'],
      ['A roof with a helicopter left of the pyramid', 'helicopter'],
      ['A helicopter lifting off the roof', 'helicopter'],
      ['A yard, a van pulling out of the gate', 'van'],
      ['A lane, the van off to one side', 'van'],
      ['A yard with a van away from the gate', 'van'],
      ['A lake with a boat out on the water', 'boat'],
      ['A quay with a ferry still moored', 'ship'],
      // An aircraft in the air over the place is in its picture: the story's own flies there instead (KI-802).
      ['A rooftop at night with a helicopter hovering overhead', 'helicopter'],
      ['A field with a plane flying overhead', 'aeroplane'],
    ] as const)
      expect(kinds(words), words).toEqual([[kind, false]]);
    // The thing after a verb that puts it there: "there is", "stands".
    expect(kinds('Next to the postbox stands a red car')).toEqual([['car', false]]);
    expect(kinds('A yard; there is a van by the gate')).toEqual([['van', false]]);
    expect(kinds('There is no van in the yard')).toEqual([]);
    expect(kinds('The roof, the helicopter is a prop')).toEqual([]);
  });

  it("not a vehicle's word in another sense", () => {
    for (const words of [
      'A football pitch with the coach on the touchline',
      'A gym with the coach by the ropes',
      'A tent, a train of camels outside',
      'A field hospital, a train of wounded men',
      'A desert track with a camel train resting by a well',
      'A cathedral nave with the bride and her long train',
      'A carpenter workshop with a wooden plane on the bench',
      'A joinery with a plane on the workbench',
      'A cluttered office, a raft of paperwork on the desk',
    ])
      expect(kinds(words), words).toEqual([]);
    expect(kinds('A platform with a train of six carriages')).toEqual([['bus or lorry', false]]);
    expect(kinds('A river with a raft of logs drifting')).toEqual([['boat', false]]);
    expect(kinds('A sports ground with a coach parked by the pitch')).toEqual([['bus or lorry', false]]);
  });

  it('not a thing of the place named after a vehicle, a name, a sign or a copy', () => {
    for (const words of [
      'A boat shed by the lake',
      'A ferry landing with a ticket booth',
      'A taxi rank outside the station',
      'A bus shelter and a bench',
      'A beach with a lifeboat station',
      'A pub called The Ship with a red door',
      'A wall with a mural of a ship',
      'A shelf with a ship in a bottle',
      'A windowsill with a model aeroplane',
      'A kiosk with a sign reading "TAXI" above the hatch',
      'A mountain station with a cable car above the pines',
      'A siding with a dining car and a water tower',
    ])
      expect(kinds(words), words).toEqual([]);
    // Named all the same, in a way that is not standing there: the words without the kind must lose these too.
    expect([...largeKindsMentioned('Stockholm rooftops at night seen from the helicopter')]).toEqual(['helicopter']);
    expect([...largeKindsMentioned('A helicopter pad on the roof')]).toEqual([]);
  });

  it('several: a plural, a count, another of it, a second one named apart', () => {
    expect(kinds('An apron with aircraft parked along the runway')).toEqual([['aeroplane', true]]);
    expect(kinds('A quay with a ferry and another ferry behind it')).toEqual([['ship', true]]);
    expect(kinds('A hangar with one helicopter of two inside')).toEqual([['helicopter', true]]);
    expect(kinds('A roof with a helicopter. A helicopter hovers above.')).toEqual([['helicopter', true]]);
    // The same one named again is one.
    expect(kinds('A roof with a helicopter. The helicopter stands by the pyramid.')).toEqual([['helicopter', false]]);
    expect(kinds('A stop with a two-door sedan')).toEqual([['car', false]]);
  });

  it('the thing a vehicle is, within its kind', () => {
    const named = (words: string) => [...largeKindsNamed(words)].map(([kind, n]) => [kind, n.thing, n.mixed]);
    expect(named('A platform with a steam train')).toEqual([['bus or lorry', 'train', false]]);
    expect(named('A street with a fire engine outside the station')).toEqual([['bus or lorry', 'fire engine', false]]);
    expect(named('A depot with a bus and a lorry')).toEqual([['bus or lorry', 'bus', true]]);
    expect(named('A street with a streetcar at the stop')).toEqual([['bus or lorry', 'tram', false]]);
    expect(named('A canal with a barge under the bridge')).toEqual([['boat', 'barge', false]]);
    expect(named('A lake with a speedboat by the jetty')).toEqual([['boat', 'motorboat', false]]);
    expect(named('A lake with a rowing boat by the jetty')).toEqual([['boat', 'rowing boat', false]]);
    // A word for any of the kind says which thing it is only where nothing else does.
    expect(named('A harbour with a fishing boat at the quay')).toEqual([['boat', 'boat', false]]);
    expect(named('A harbour with a lifeboat at the quay; the boat rocks')).toEqual([['boat', 'lifeboat', false]]);
    expect(named('A harbour with a boat at the quay; the lifeboat is moored there')).toEqual([['boat', 'lifeboat', false]]);
    // A fire truck is a fire engine, not a lorry (the second review).
    expect(named('A street with a fire truck outside the station')).toEqual([['bus or lorry', 'fire engine', false]]);
    expect(named('A yard with a truck by the gate')).toEqual([['bus or lorry', 'lorry', false]]);
    expect(largeThingOf(TRAIN.name, TRAIN.description)).toBe('train');
    expect(largeThingOf(ENGINE.name, ENGINE.description)).toBe('fire engine');
    expect(largeThingOf(HELI.name, HELI.description)).toBe('helicopter');
    expect(largeThingOf('Getaway vehicle', 'a dark blue estate car parked by the fence')).toBe('car');
    expect(largeThingOf(HAMMER.name, HAMMER.description)).toBeNull();
    // A cable car and a railway's dining car are no car; a streetcar is a tram.
    expect(largeKindOf('The cable car')).toBeNull();
    expect(largeKindOf('The dining car')).toBeNull();
    expect(largeKindOf('The old streetcar')?.kind).toBe('bus or lorry');
    expect(largeKindOf('Getaway speedboat', 'A fast white speedboat')?.kind).toBe('boat');
  });

  it("a prop's vehicle kind is read from what its words call it", () => {
    expect(vehicleKindOf(HELI.name, HELI.description)).toBe('helicopter');
    expect(vehicleKindOf(VAN.name, VAN.description)).toBe('van');
    expect(vehicleKindOf('Police boat', 'A grey police launch')).toBe('boat');
    expect(vehicleKindOf(HAMMER.name, HAMMER.description)).toBeNull();
    expect(vehicleKindOf('Car keys', 'A ring of car keys')).toBeNull();
    expect(vehicleKindOf('Toy car', 'A small red toy car')).toBeNull();
  });
});

describe("a place's words without the vehicle the story brings (KI-803)", () => {
  it('the vehicle goes with what was said of it alone; where it stood takes its place', () => {
    expect(withoutLargeKinds(ROOF_WORDS, ['helicopter'])).toBe(ROOF_BARE);
    expect(withoutLargeKinds('A quiet lane behind the depot, a white van by the kerb, bins along the wall.', ['van'])).toBe('A quiet lane behind the depot, the kerb, bins along the wall.');
    expect(withoutLargeKinds('A yard with a helicopter on the grass and a shed', ['helicopter'])).toBe('A yard with the grass and a shed');
    expect(withoutLargeKinds('Roof with the broken pyramid pane and the idling helicopter, with a cutaway of the atrium and floors below; no staff', ['helicopter'])).toBe('Roof with the broken pyramid pane, with a cutaway of the atrium and floors below; no staff');
    expect(withoutLargeKinds('The roof with a helicopter', ['helicopter'])).toBe('The roof');
    // The place is what is left, whatever the sentence started on.
    expect(withoutLargeKinds('A helicopter on a flat depot roof, glass pyramid behind, city skyline', ['helicopter'])).toBe('A flat depot roof, glass pyramid behind, city skyline');
    expect(withoutLargeKinds('Helicopter on the roof', ['helicopter'])).toBe('The roof');
    expect(withoutLargeKinds('A square with a tram beside the fountain and the town hall', ['bus or lorry'])).toBe('A square with the fountain and the town hall');
    expect(withoutLargeKinds('A lorry reversing into the loading bay', ['bus or lorry'])).toBe('The loading bay');
  });

  it('its parts, its brackets and what only said where it was go with it', () => {
    expect(withoutLargeKinds('A roof with a helicopter, rotors still turning, skyline behind', ['helicopter'])).toBe('A roof, skyline behind');
    expect(withoutLargeKinds('A lane with a van, its doors open, and bins', ['van'])).toBe('A lane, and bins');
    expect(withoutLargeKinds('A roof with a helicopter (white, with a red stripe) at dawn', ['helicopter'])).toBe('A roof at dawn');
    expect(withoutLargeKinds('Roof (a fuel drum, a helicopter) at dawn', ['helicopter'])).toBe('Roof (a fuel drum) at dawn');
    expect(withoutLargeKinds('A flat roof with a helicopter to one side and, beyond it, the skyline', ['helicopter'])).toBe('A flat roof, the skyline');
    expect(withoutLargeKinds('A courtyard. In the corner, a black car. Ivy on the walls.', ['car'])).toBe('A courtyard. Ivy on the walls.');
    expect(withoutLargeKinds('A square. On the left, a tram; on the right, a fountain.', ['bus or lorry'])).toBe('A square. On the right, a fountain.');
    expect(withoutLargeKinds('A depot yard: in the middle a lorry, by the gate a guard hut', ['bus or lorry'])).toBe('A depot yard: by the gate a guard hut');
    expect(withoutLargeKinds('A stop with the no. 7 bus at the kerb', ['bus or lorry'])).toBe('A stop with the kerb');
  });

  it('a state it is in goes with it; so does what is said of it after where it stood (the second review)', () => {
    expect(withoutLargeKinds('A three-masted ship at anchor off Cape Cod, grey sea, low dunes', ['ship'])).toBe('Cape Cod, grey sea, low dunes');
    expect(withoutLargeKinds('A bay with a ship at anchor, dunes behind', ['ship'])).toBe('A bay, dunes behind');
    expect(withoutLargeKinds('A harbour with a ship under sail', ['ship'])).toBe('A harbour');
    expect(withoutLargeKinds('A street at night with a car in flames', ['car'])).toBe('A street at night');
    expect(withoutLargeKinds('A wrecked car on fire in a ditch', ['car'])).toBe('A ditch');
    expect(withoutLargeKinds('A yard with a lorry under repair', ['bus or lorry'])).toBe('A yard');
    expect(withoutLargeKinds('A yard with a car up on blocks', ['car'])).toBe('A yard');
    expect(withoutLargeKinds('A street with a bus out of service at the kerb', ['bus or lorry'])).toBe('A street with the kerb');
    expect(withoutLargeKinds('A road with a car upside down in a ditch', ['car'])).toBe('A road with a ditch');
    // After where it stood, its own parts go; "its" may be the place's there, and stays.
    expect(withoutLargeKinds('A roof, a helicopter on the pad, rotors still turning, skyline behind', ['helicopter'])).toBe('A roof, the pad, skyline behind');
    expect(withoutLargeKinds('A quiet lane, a white van at the kerb, its back doors open, bins along the wall', ['van'])).toBe('A quiet lane, the kerb, bins along the wall');
    expect(withoutLargeKinds('A moonlit harbour, the getaway boat at the jetty, its engine ticking, nets on the wall', ['boat'])).toBe('A moonlit harbour, the jetty, nets on the wall');
    expect(withoutLargeKinds('A depot roof with a helicopter by the glass pyramid, its panes lit from below', ['helicopter'])).toBe('A depot roof with the glass pyramid, its panes lit from below');
    // How it looks goes with it.
    expect(withoutLargeKinds('A helicopter, white with a red stripe, on the depot roof', ['helicopter'])).toBe('The depot roof');
    expect(withoutLargeKinds('The depot roof with a helicopter, white with a red stripe, by the pyramid', ['helicopter'])).toBe('The depot roof, by the pyramid');
    expect(withoutLargeKinds('A roof with a helicopter, white walls behind', ['helicopter'])).toBe('A roof, white walls behind');
  });

  it('no link or mark is left hanging, and nothing of the place is lost with it (the second review)', () => {
    expect(withoutLargeKinds('A square with a fountain and, to the right, a tram waiting.', ['bus or lorry'])).toBe('A square with a fountain.');
    expect(withoutLargeKinds('A street of red-brick houses with, outside number 12, a parked red car.', ['car'])).toBe('A street of red-brick houses.');
    expect(withoutLargeKinds('Next to the postbox stands a red car, on a street of red-brick houses.', ['car'])).toBe('The postbox, on a street of red-brick houses.');
    expect(withoutLargeKinds('A yard; there is a van by the gate', ['van'])).toBe('A yard; the gate');
    expect(withoutLargeKinds('A lane behind the depot; a white van, engine running, waits by the kerb.', ['van'])).toBe('A lane behind the depot; the kerb.');
    expect(withoutLargeKinds('A roof with a helicopter (the helicopter is not shown: it is a prop) at dawn', ['helicopter'])).toBe('A roof at dawn');
  });

  it('only the kinds asked for; the text itself where it names none; null where the place cannot be put without them', () => {
    const harbour = 'A harbour with a fishing boat at the quay and a lorry on the dock';
    expect(withoutLargeKinds(harbour, ['boat'])).toBe('A harbour with the quay and a lorry on the dock');
    expect(withoutLargeKinds(harbour, ['boat', 'bus or lorry'])).toBe('A harbour with the quay and the dock');
    expect(withoutLargeKinds(ROOF_PLANNED, ['helicopter'])).toBe(ROOF_PLANNED);
    expect(withoutLargeKinds(ROOF_WORDS, ['van'])).toBe(ROOF_WORDS);
    // Nothing of the place is left: the vehicle alone, with the time of day, with its own parts.
    for (const words of ['A helicopter', 'The van', 'A helicopter at night.', 'A van, its door open', 'A helicopter seen from below', 'A helicopter, early-morning colour wash']) expect(withoutLargeKinds(words, ['helicopter', 'van']), words).toBeNull();
  });

  it('what is left never names the kind again, in any form', () => {
    const all = ['helicopter', 'aeroplane', 'van', 'bus or lorry', 'car', 'boat', 'ship'];
    for (const words of [
      ROOF_WORDS,
      HANGAR_WORDS,
      'Stockholm rooftops at night seen from the helicopter',
      "A roof, the helicopter's tail over the edge, skyline behind",
      'A kiosk with a sign reading "TAXI" above the hatch, a taxi at the kerb',
      'A quay with a ferry and another ferry behind it',
      'A yard with a pick-up truck and a fork-lift truck',
      'A lane with a tractor pulling a plough',
      'A depot yard at night, a lorry reversing into the bay, two vans by the gate',
      'A street: a bus, a car and a bicycle rack',
    ]) {
      const left = withoutLargeKinds(words, all);
      if (left !== null) expect([...largeKindsMentioned(left)].filter((kind) => all.includes(kind)), `${words} -> ${left}`).toEqual([]);
    }
    expect(withoutLargeKinds('Stockholm rooftops at night seen from the helicopter', ['helicopter'])).toBe('Stockholm rooftops at night');
    // A thing of the place named after the vehicle is the place's.
    expect(withoutLargeKinds('A roof with a helicopter pad', ['helicopter'])).toBe('A roof with a helicopter pad');
  });
});

describe('a set painted with a vehicle the story casts is staged in a picture of the place without it (KI-803)', () => {
  it("story 1's roof: staged in a twin under a key of its own, painted from the library's words without the helicopter", () => {
    const before = plan();
    const r = setsCleared(before, library());
    expect(twinKeyOf(ROOF, ['helicopter'])).toBe(TWIN);
    expect(r.renamed).toEqual(new Map([[ROOF, TWIN]]));
    expect(r.cleared).toEqual(new Map([[TWIN, ['helicopter']]]));
    expect(r.own).toEqual(new Map([[TWIN, [HELI.key]]]));
    expect(r.origins).toEqual(new Map([[TWIN, ROOF]]));
    // The twin takes the set's place in the plan, with its shots; it is yet to be painted.
    expect(r.plan.sets[0]).toEqual({ key: TWIN, name: 'Depot roof', description: ROOF_BARE, reuse: false, shots: ['SH030', 'SH031'], without: ['helicopter'], own: [HELI.key] });
    // The hangar's two helicopters are its own: it is the set it was.
    expect(r.plan.sets[1]).toBe(before.sets[1]);
    expect(r.plan.sets).toHaveLength(2);
    expect(r.notes).toEqual([`set ${ROOF} has a helicopter painted in, and the story casts its own: its scenes are staged in ${TWIN}, the same place painted without it (KI-803)`]);
    expect(r.plan.notes).toEqual(["the art director's note", ...r.notes]);
    // Nothing else of the plan changes, and the plan it was given is as it was.
    expect({ ...r.plan, sets: before.sets, notes: before.notes }).toEqual(before);
    expect(before).toEqual(plan());
  });

  it('painted once: a later render finds the twin in the library and reuses it, as the library describes it', () => {
    const r = setsCleared(plan(), library([{ key: TWIN, name: 'Depot roof', description: `${ROOF_BARE}.` }]));
    expect(r.plan.sets[0]).toMatchObject({ key: TWIN, description: `${ROOF_BARE}.`, reuse: true, without: ['helicopter'], own: [HELI.key] });
    expect(r.notes).toEqual([`set ${ROOF} has a helicopter painted in, and the story casts its own: its scenes are staged in ${TWIN}, the same place as the library has it without it (KI-803)`]);
  });

  it('not where the story casts no vehicle of the kind: the painted one is scenery, and the plan is the plan', () => {
    const none = plan({ props: [HAMMER] });
    expect(setsCleared(none, library())).toEqual({ plan: none, ...NONE });
    expect(setsCleared(none, library()).plan).toBe(none);
    // A van is cast: the roof's helicopter is nobody's prop.
    const van = plan({ props: [VAN] });
    expect(setsCleared(van, library()).plan).toBe(van);
  });

  it('not another thing of the same size: a platform painted with a train has no fire engine of the story on it', () => {
    const PLATFORM = 'set-platform';
    const platform: PlanSet = { key: PLATFORM, name: 'Platform', description: 'A long platform under a glass roof.', reuse: true, shots: ['SH001'] };
    const rows = lib({ key: PLATFORM, name: 'Platform', description: 'A long platform under a glass roof with a steam train at the buffers' });
    const engine = plan({ props: [ENGINE], sets: [platform] });
    expect(setsCleared(engine, rows).plan).toBe(engine);
    // The story's own train is that train.
    const train = setsCleared(plan({ props: [TRAIN, ENGINE], sets: [platform] }), rows);
    expect(train.plan.sets[0]).toEqual({ key: 'set-platform-no-bus-or-lorry', name: 'Platform', description: 'A long platform under a glass roof with the buffers', reuse: false, shots: ['SH001'], without: ['bus or lorry'], own: [TRAIN.key] });
    expect(train.notes).toEqual(['set set-platform has a train painted in, and the story casts its own: its scenes are staged in set-platform-no-bus-or-lorry, the same place painted without it (KI-803)']);
    // The choreographer is told of the train alone.
    expect(ownVehiclesNote(train.plan, train.plan.sets[0]!)).toBe(" — NOT IN THIS PICTURE: the story's train (prop the-night-train). Stage the prop in every shot of this set that has it there: standing, arriving or leaving");
  });

  it("the twin is the library's place, whatever the plan's words: its name loses the vehicle too", () => {
    const named = plan({ sets: [roof({ name: 'Depot roof with the helicopter', description: "The flat grey roof of the depot with a glass pyramid in the middle, the robbers' helicopter to one side." })] });
    expect(setsCleared(named, library()).plan.sets[0]).toEqual({ key: TWIN, name: 'Depot roof', description: ROOF_BARE, reuse: false, shots: ['SH030', 'SH031'], without: ['helicopter'], own: [HELI.key] });
    const alone = plan({ sets: [roof({ name: 'The helicopter', description: 'A helicopter' })] });
    expect(setsCleared(alone, library()).plan.sets[0]).toMatchObject({ key: TWIN, name: 'Flat depot roof with the glass pyramid in the middle above the atrium', description: ROOF_BARE });
  });

  it("where the library's words are of the vehicle alone the plan's describe the place; where neither can, the set is left", () => {
    const PAD = 'set-the-helicopter-on-the-h';
    const rows = lib({ key: PAD, name: 'The helicopter', description: 'A helicopter, early-morning colour wash' });
    const pad: PlanSet = { key: PAD, name: 'Landing pad', description: 'A painted landing circle on a flat roof, a helicopter in the middle.', reuse: true, shots: ['SH001'] };
    const r = setsCleared(plan({ sets: [pad] }), rows);
    expect(r.plan.sets[0]).toMatchObject({ key: twinKeyOf(PAD, ['helicopter']), name: 'Landing pad', description: 'A painted landing circle on a flat roof.', reuse: false });
    const bare = plan({ sets: [{ ...pad, description: 'A helicopter at night.' }] });
    const left = setsCleared(bare, rows);
    expect(left.plan.sets).toBe(bare.sets);
    expect(left.cleared.size).toBe(0);
    expect(left.notes).toEqual([`set ${PAD} has a helicopter painted in and the story casts its own, but its description cannot be put without it: left as it is (KI-803)`]);
  });

  it('a set this render is yet to paint is described without the vehicle, under its own key', () => {
    const lane: PlanSet = { key: 'set-quiet-lane', name: 'Quiet lane with a van', description: 'A quiet lane behind the depot, a white van by the kerb, bins along the wall.', reuse: false, shots: ['SH050'] };
    const before = plan({ props: [VAN], sets: [lane, hangar()] });
    const r = setsCleared(before, library());
    expect(r.plan.sets[0]).toEqual({ key: 'set-quiet-lane', name: 'Quiet lane', description: 'A quiet lane behind the depot, the kerb, bins along the wall.', reuse: false, shots: ['SH050'], without: ['van'], own: [VAN.key] });
    expect(r.renamed.size).toBe(0);
    expect(r.cleared).toEqual(new Map([['set-quiet-lane', ['van']]]));
    expect(r.notes).toEqual(['set set-quiet-lane was described with a van in it, and the story casts its own: it is painted without it (KI-803)']);
    // Described by the vehicle alone, nothing of the place is left to paint: it is left as it is, and said.
    const only: PlanSet = { key: 'set-the-helicopter', name: 'The helicopter', description: 'A helicopter', reuse: false, shots: ['SH060'] };
    const bare = plan({ sets: [only] });
    const left = setsCleared(bare, library());
    expect(left.plan.sets).toBe(bare.sets);
    expect(left.cleared.size).toBe(0);
    expect(left.notes).toEqual(['set set-the-helicopter is described with a helicopter in it and the story casts its own, but its description cannot be put without it: left as it is (KI-803)']);
    expect(left.plan.notes).toEqual(["the art director's note", ...left.notes]);
  });

  it('made again after it painted the set without the vehicle: the library has the place bare, and the vehicle is still its prop there', () => {
    const LANE = 'set-quiet-lane';
    const lane: PlanSet = { key: LANE, name: 'Quiet lane with a van', description: 'A quiet lane behind the depot, a white van by the kerb, bins along the wall.', reuse: false, shots: ['SH050'] };
    const before = plan({ props: [VAN], sets: [lane] });
    const first = setsCleared(before, lib());
    // The first try painted it from these words, and the library keeps them.
    const painted = lib({ key: LANE, name: first.plan.sets[0]!.name, description: first.plan.sets[0]!.description });
    const second = setsCleared(before, painted);
    expect(second.plan.sets[0]).toEqual(first.plan.sets[0]);
    expect(second.cleared).toEqual(first.cleared);
    expect(second.own).toEqual(new Map([[LANE, [VAN.key]]]));
    expect(second.renamed.size).toBe(0);
    expect(second.notes).toEqual([`set ${LANE} is described with a van in it, and the story casts its own: the library's picture of the place has none, so its scenes stage the story's own there (KI-803)`]);
  });

  it('not in a room: no vehicle is staged in one', () => {
    const room: PlanSet = { key: 'set-counting-room-door', name: 'Counting room door', description: 'A lorry at the door to the counting room', reuse: false, shots: ['SH001'] };
    const before = plan({ props: [LORRY], sets: [room] });
    const r = setsCleared(before, lib());
    expect(r.plan.sets).toBe(before.sets);
    expect(r.notes).toEqual(['set set-counting-room-door is described with a lorry in it and the story casts its own, but the place is a room, where no vehicle is staged: left as it is (KI-803)']);
  });

  it('a vehicle the words name without saying it stands there is said, and left', () => {
    const view: PlanSet = { key: 'set-rooftops', name: 'Rooftops', description: 'Stockholm rooftops at night seen from the helicopter', reuse: false, shots: ['SH001'] };
    const before = plan({ sets: [view] });
    const r = setsCleared(before, lib());
    expect(r.plan.sets).toBe(before.sets);
    expect(r.cleared.size).toBe(0);
    expect(r.notes).toEqual(["set set-rooftops's description mentions a helicopter without saying one stands in its picture: left as it is (KI-803)"]);
  });

  it('a twin the plan names already takes the shots of the set it is the twin of', () => {
    const twin: PlanSet = { key: TWIN, name: 'Depot roof', description: ROOF_PLANNED, reuse: true, shots: ['SH104', 'SH031'] };
    const r = setsCleared(plan({ sets: [roof(), hangar(), twin] }), library([{ key: TWIN, name: 'Depot roof', description: ROOF_BARE }]));
    expect(r.plan.sets.map((s) => s.key)).toEqual([HANGAR, TWIN]);
    expect(r.plan.sets[1]).toEqual({ ...twin, shots: ['SH104', 'SH031', 'SH030'], without: ['helicopter'], own: [HELI.key] });
    expect(r.renamed).toEqual(new Map([[ROOF, TWIN]]));
    expect(r.cleared).toEqual(new Map([[TWIN, ['helicopter']]]));
  });

  it('a twin a later render names by itself is that place too: the vehicle is its prop there, with nothing to report', () => {
    const twin: PlanSet = { key: TWIN, name: 'Depot roof', description: ROOF_PLANNED, reuse: true, shots: ['SH030'] };
    const before = plan({ sets: [twin, hangar()] });
    const r = setsCleared(before, library([{ key: TWIN, name: 'Depot roof', description: ROOF_BARE }]));
    expect(r.plan.sets[0]).toEqual({ ...twin, without: ['helicopter'], own: [HELI.key] });
    expect(r.cleared).toEqual(new Map([[TWIN, ['helicopter']]]));
    expect(r.origins).toEqual(new Map([[TWIN, ROOF]]));
    expect(r.renamed.size).toBe(0);
    expect(r.notes).toEqual([]);
    expect(r.plan.notes).toEqual(before.notes);
    // Not where this story casts no helicopter: the twin is a roof like any other.
    const none = plan({ props: [VAN], sets: [twin, hangar()] });
    expect(setsCleared(none, library([{ key: TWIN, name: 'Depot roof', description: ROOF_BARE }])).plan).toBe(none);
  });

  it('each choice of vehicles has its own twin; a twin of a twin is its first set\'s; a long key keeps a mark of its own', () => {
    const HARBOUR = 'set-harbour';
    const words = 'A harbour with a fishing boat at the quay and a lorry on the dock';
    const harbour: PlanSet = { key: HARBOUR, name: 'Harbour', description: 'A grey harbour at dawn, cranes along the quay.', reuse: true, shots: ['SH001'] };
    const rows = lib({ key: HARBOUR, name: 'Harbour', description: words });
    const one = setsCleared(plan({ props: [BOAT], sets: [harbour] }), rows);
    expect(one.plan.sets[0]).toMatchObject({ key: 'set-harbour-no-boat', description: 'A harbour with the quay and a lorry on the dock', without: ['boat'] });
    const both = setsCleared(plan({ props: [LORRY, BOAT], sets: [harbour] }), rows);
    expect(both.plan.sets[0]).toMatchObject({ key: 'set-harbour-no-boat-bus-or-lorry', description: 'A harbour with the quay and the dock', without: ['boat', 'bus or lorry'], own: [BOAT.key, LORRY.key] });
    expect(both.notes).toEqual(['set set-harbour has a boat and a lorry painted in, and the story casts its own: its scenes are staged in set-harbour-no-boat-bus-or-lorry, the same place painted without them (KI-803)']);
    // Words for any boat ("a boat") and the story's one boat, a lifeboat: it is that one. Not where the story casts two kinds of boat.
    const LIFEBOAT: PlanProp = { key: 'lifeboat', name: 'The lifeboat', description: 'An orange lifeboat', reuse: false, sizeVsPerson: 0.6, large: true };
    const DINGHY: PlanProp = { key: 'dinghy', name: 'The dinghy', description: 'A small grey dinghy', reuse: false, sizeVsPerson: 0.6, large: true };
    const anyBoat = lib({ key: HARBOUR, name: 'Harbour', description: 'A harbour with a boat at the quay' });
    expect(setsCleared(plan({ props: [LIFEBOAT], sets: [harbour] }), anyBoat).plan.sets[0]).toMatchObject({ key: 'set-harbour-no-boat', without: ['boat'], own: [LIFEBOAT.key] });
    expect(setsCleared(plan({ props: [LIFEBOAT, DINGHY], sets: [harbour] }), anyBoat).cleared.size).toBe(0);
    // Words that name a lifeboat, and the story's one boat named as any boat: it is that one too. A barge is not a lifeboat.
    const named = lib({ key: HARBOUR, name: 'Harbour', description: 'A harbour with a lifeboat at the quay' });
    expect(setsCleared(plan({ props: [BOAT], sets: [harbour] }), named).plan.sets[0]).toMatchObject({ key: 'set-harbour-no-boat', own: [BOAT.key] });
    const barge: PlanProp = { key: 'barge', name: 'The barge', description: 'A long coal barge', reuse: false, sizeVsPerson: 0.6, large: true };
    expect(setsCleared(plan({ props: [barge], sets: [harbour] }), named).cleared.size).toBe(0);
    // The pair's twin, named by a later render that casts only the boat: the boat is its prop there.
    const later = setsCleared(plan({ props: [BOAT], sets: [{ ...harbour, key: 'set-harbour-no-boat-bus-or-lorry' }] }), rows);
    expect(later.cleared).toEqual(new Map([['set-harbour-no-boat-bus-or-lorry', ['boat']]]));
    // The boat's twin, in the library with the lorry still in its words, named by a story that casts both: the twin
    // of that twin is the harbour without both, under the one key, and both are its props there.
    const boatless = { key: 'set-harbour-no-boat', name: 'Harbour', description: 'A harbour with the quay and a lorry on the dock' };
    const chained = setsCleared(plan({ props: [LORRY, BOAT], sets: [{ ...harbour, key: boatless.key }] }), lib(rows.sets[0]!, boatless));
    expect(chained.plan.sets[0]).toMatchObject({ key: 'set-harbour-no-boat-bus-or-lorry', description: 'A harbour with the quay and the dock', without: ['boat', 'bus or lorry'], own: [BOAT.key, LORRY.key] });
    expect(chained.renamed).toEqual(new Map([[boatless.key, 'set-harbour-no-boat-bus-or-lorry']]));
    expect(chained.origins.get('set-harbour-no-boat-bus-or-lorry')).toBe(HARBOUR);
    // A key too long for a cast key is cut with a mark of the whole: never the set's own key, never another twin's.
    const long = 'set-a-very-long-key-for-a-set-that-goes-on-and-on';
    const a = twinKeyOf(long, ['helicopter']);
    const b = twinKeyOf(long, ['van']);
    expect(a).toMatch(/^set-a-very-long-key-for-a-set-that-goes-on-a-[0-9a-f]{5}$/);
    expect(a.length).toBeLessThanOrEqual(50);
    expect(new Set([a, b, castKeyOf(long)]).size).toBe(3);
  });
});

describe('the choreographer stages with the plan as this story stages it (KI-803)', () => {
  const scenes = (...sets: (string | null)[]) => ({ scenes: sets.map((set, i) => ({ shotKey: `SH00${i + 1}`, set })) }) as unknown as ChoreographyOutput;

  it('is told the vehicle is not in the picture and is its prop to stage there', () => {
    const r = setsCleared(plan(), library());
    const note = ' — NOT IN THIS PICTURE: the story\'s helicopter (prop the-abandoned-bell-206-jetranger). Stage the prop in every shot of this set that has it there: standing, arriving or leaving';
    expect(ownVehiclesNote(r.plan, r.plan.sets[0]!)).toBe(note);
    expect(ownVehiclesNote(r.plan, r.plan.sets[1]!)).toBe('');
    // A plan without that prop has nothing to stage.
    expect(ownVehiclesNote(plan({ props: [VAN] }), r.plan.sets[0]!)).toBe('');
    // The brief's line for the place says so, in the words the twin is painted from; the hangar's is as it was.
    const sets = planBrief(r.plan, library()).split('\n').filter((l) => l.startsWith('- set '));
    expect(sets).toEqual([
      `- set ${TWIN} — Depot roof: ${ROOF_BARE.slice(0, SET_BRIEF_CHARS)} (shots SH030, SH031)${note}`,
      `- set ${HANGAR} — Police helicopter hangar: A wide low warm cream hangar with brick-red trim and one big sliding door. (shots SH001)`,
    ]);
    // A plan with nothing cleared is briefed as before.
    expect(planBrief(plan(), library())).not.toContain('NOT IN THIS PICTURE');
    // Two of the story's: each named.
    const both = setsCleared(plan({ props: [LORRY, BOAT], sets: [{ key: 'set-harbour', name: 'Harbour', description: 'A harbour.', reuse: true, shots: ['SH001'] }] }), lib({ key: 'set-harbour', name: 'Harbour', description: 'A harbour with a fishing boat at the quay and a lorry on the dock' }));
    expect(ownVehiclesNote(both.plan, both.plan.sets[0]!)).toBe(" — NOT IN THIS PICTURE: the story's lorry and boat (props the-lorry, police-boat). Stage each of them in every shot of this set that has it there: standing, arriving or leaving");
  });

  it('an answer that names the set its twin stands in for is staged in the twin; any other is the answer itself', () => {
    const renamed = new Map([[ROOF, TWIN]]);
    const out = scenes(ROOF, HANGAR, null, ROOF);
    expect(inClearedSets(out, renamed).scenes.map((s) => s.set)).toEqual([TWIN, HANGAR, null, TWIN]);
    expect(out.scenes.map((s) => s.set)).toEqual([ROOF, HANGAR, null, ROOF]);
    const other = scenes(HANGAR, null);
    expect(inClearedSets(other, renamed)).toBe(other);
    expect(inClearedSets(out, new Map())).toBe(out);
    expect(inClearedSets(null, renamed)).toBeNull();
    expect(inClearedSets(undefined, renamed)).toBeUndefined();
  });
});

/** An answer: each scene's set, and the cast props staged in it. */
const out = (...rows: [set: string | null, ...props: string[]][]) =>
  ({ scenes: rows.map(([set, ...props], i) => ({ shotKey: `SH00${i + 1}`, set, props: props.map((prop, n) => ({ id: `p${n + 1}`, prop })) })), newCast: { characters: [], poses: [], props: [], sets: [] } }) as unknown as ChoreographyOutput;
const setsOf = (o: ChoreographyOutput | null) => o?.scenes.map((s) => s.set);

describe("a place made without its vehicle is the vehicle's place only where a shot stages it there (KI-803)", () => {
  const LANE = 'set-quiet-lane';
  const lane: PlanSet = { key: LANE, name: 'Quiet lane with a van', description: 'A quiet lane behind the depot, a white van by the kerb, bins along the wall.', reuse: false, shots: ['SH050'] };

  it('a shot stages the vehicle in the twin: the twin stays, and every answer is staged in it', () => {
    const before = plan();
    const was = setsCleared(before, library());
    // One answer names the set by the key the library has it under (a saved one): it is the twin's scene all the same.
    const answers = [out([TWIN, HAMMER.key], [HANGAR]), null, out([ROOF, HELI.key])];
    const r = setsStaged(before, library(), was, answers);
    expect(r.cleared).toBe(was);
    expect(r.outputs.map(setsOf)).toEqual([[TWIN, HANGAR], undefined, [TWIN]]);
    expect(r.outputs[0]).toBe(answers[0]);
    expect(r.keys).toEqual(new Map([[ROOF, TWIN]]));
    // A plan with nothing cleared: the answers as they came.
    const none = plan({ props: [HAMMER] });
    const same = setsStaged(none, library(), setsCleared(none, library()), answers);
    expect(same.outputs).toEqual(answers);
    expect(same.keys.size).toBe(0);
  });

  it('no shot stages it there: the set goes back to how the art director had it, with nothing to paint', () => {
    const before = plan();
    const was = setsCleared(before, library());
    // The hammer on the roof and the helicopter in the hangar: nobody staged the story's helicopter on the roof.
    const r = setsStaged(before, library(), was, [out([TWIN, HAMMER.key], [HANGAR, HELI.key]), null]);
    expect(r.cleared.plan.sets).toBe(before.sets);
    expect(r.cleared.renamed.size).toBe(0);
    expect(r.cleared.cleared.size).toBe(0);
    expect(r.cleared.asIs).toEqual(new Map([[ROOF, new Map([['helicopter', 'unstaged']])]]));
    const note = `set ${ROOF} has a helicopter painted in and the story casts its own, but no shot stages it there: the set is left as it is (KI-803)`;
    expect(r.cleared.notes).toEqual([note]);
    expect(r.cleared.plan.notes).toEqual(["the art director's note", note]);
    // The scenes staged in the twin are staged in the set, and so is a later answer that still names the twin.
    expect(r.outputs.map(setsOf)).toEqual([[ROOF, HANGAR], undefined]);
    expect(r.keys).toEqual(new Map([[TWIN, ROOF]]));
    expect(setsOf(inClearedSets(out([TWIN], [ROOF], [HANGAR]), r.keys))).toEqual([ROOF, ROOF, HANGAR]);
    // No answer at all (the choreography failed): the same.
    expect(setsStaged(before, library(), was, [null]).cleared.plan.sets).toBe(before.sets);
    // The set as the art director had it is briefed as any set.
    expect(planBrief(r.cleared.plan, library())).not.toContain('NOT IN THIS PICTURE');
  });

  it('each set by itself, each kind by itself', () => {
    const before = plan({ props: [HELI, VAN], sets: [roof(), lane] });
    const was = setsCleared(before, library());
    expect([...was.cleared]).toEqual([
      [TWIN, ['helicopter']],
      [LANE, ['van']],
    ]);
    // The helicopter is staged on the roof; nothing of the story's is staged in the lane.
    const r = setsStaged(before, library(), was, [out([TWIN, HELI.key], [LANE, HAMMER.key])]);
    expect(r.cleared.plan.sets[0]).toMatchObject({ key: TWIN, description: ROOF_BARE, without: ['helicopter'] });
    // A set yet to be painted is painted as it was described, its van in it.
    expect(r.cleared.plan.sets[1]).toBe(lane);
    expect(r.cleared.renamed).toEqual(new Map([[ROOF, TWIN]]));
    expect(r.cleared.cleared).toEqual(new Map([[TWIN, ['helicopter']]]));
    expect(r.cleared.notes).toEqual([
      `set ${ROOF} has a helicopter painted in, and the story casts its own: its scenes are staged in ${TWIN}, the same place painted without it (KI-803)`,
      `set ${LANE} is described with a van in it and the story casts its own, but no shot stages it there: the set is left as it is (KI-803)`,
    ]);
    expect(r.keys).toEqual(new Map([[ROOF, TWIN]]));
    expect(r.outputs.map(setsOf)).toEqual([[TWIN, LANE]]);
    // A vehicle of another kind staged in a place is not the one its picture had: the van on the roof and the
    // helicopter in the lane leave both as they were.
    const other = setsStaged(before, library(), was, [out([TWIN, VAN.key], [LANE, HELI.key])]);
    expect(other.cleared.cleared.size).toBe(0);
    expect(other.cleared.plan.sets).toBe(before.sets);
    expect(other.outputs.map(setsOf)).toEqual([[ROOF, LANE]]);
  });

  it('another thing of the same size staged there is not the one its picture had', () => {
    const PLATFORM = 'set-platform';
    const platform: PlanSet = { key: PLATFORM, name: 'Platform', description: 'A long platform under a glass roof.', reuse: true, shots: ['SH001'] };
    const rows = lib({ key: PLATFORM, name: 'Platform', description: 'A long platform under a glass roof with a steam train at the buffers' });
    const before = plan({ props: [TRAIN, ENGINE], sets: [platform] });
    const was = setsCleared(before, rows);
    const T = 'set-platform-no-bus-or-lorry';
    expect(setsStaged(before, rows, was, [out([T, TRAIN.key])]).cleared).toBe(was);
    // Only the fire engine is staged on the platform: the train stays in its picture.
    const engine = setsStaged(before, rows, was, [out([T, ENGINE.key])]);
    expect(engine.cleared.plan.sets).toBe(before.sets);
    expect(engine.outputs.map(setsOf)).toEqual([[PLATFORM]]);
  });

  it("a place with two of the story's vehicles in its words is made without the one a shot stages there alone", () => {
    const HARBOUR = 'set-harbour';
    const PAIR = 'set-harbour-no-boat-bus-or-lorry';
    const ONE = 'set-harbour-no-boat';
    const harbour: PlanSet = { key: HARBOUR, name: 'Harbour', description: 'A grey harbour at dawn with a lorry on the dock, cranes along the quay.', reuse: true, shots: ['SH001'] };
    const rows = lib({ key: HARBOUR, name: 'Harbour', description: 'A harbour with a fishing boat at the quay and a lorry on the dock' });
    const before = plan({ props: [LORRY, BOAT], sets: [harbour] });
    const was = setsCleared(before, rows);
    // The choreographer is briefed with the harbour without either.
    expect(was.plan.sets[0]).toMatchObject({ key: PAIR, description: 'A harbour with the quay and the dock', without: ['boat', 'bus or lorry'] });
    // Only the boat is staged there: the lorry stays in the words the twin is painted from, and the boat alone is the story's prop there.
    const r = setsStaged(before, rows, was, [out([PAIR, BOAT.key], [HARBOUR, HAMMER.key])]);
    expect(r.cleared.plan.sets[0]).toEqual({ key: ONE, name: 'Harbour', description: 'A harbour with the quay and a lorry on the dock', reuse: false, shots: ['SH001'], without: ['boat'], own: [BOAT.key] });
    expect(r.cleared.renamed).toEqual(new Map([[HARBOUR, ONE]]));
    expect(r.cleared.cleared).toEqual(new Map([[ONE, ['boat']]]));
    expect(r.cleared.notes).toEqual([
      `set ${HARBOUR} has a lorry painted in and the story casts its own, but no shot stages it there: it is left in the place's description (KI-803)`,
      `set ${HARBOUR} has a boat painted in, and the story casts its own: its scenes are staged in ${ONE}, the same place painted without it (KI-803)`,
    ]);
    // Every answer is staged in that twin, whichever key it names: the set's, or the twin the choreographer staged with.
    expect(r.keys).toEqual(new Map([[HARBOUR, ONE], [PAIR, ONE]]));
    expect(r.outputs.map(setsOf)).toEqual([[ONE, ONE]]);
    // Both staged there: as briefed. Neither: the harbour as the art director had it.
    expect(setsStaged(before, rows, was, [out([PAIR, BOAT.key, LORRY.key])]).cleared).toBe(was);
    const neither = setsStaged(before, rows, was, [out([PAIR, HAMMER.key])]);
    expect(neither.cleared.plan.sets).toBe(before.sets);
    expect(neither.cleared.notes).toEqual([`set ${HARBOUR} has a boat and a lorry painted in and the story casts its own, but no shot stages them there: the set is left as it is (KI-803)`]);
    expect(neither.keys).toEqual(new Map([[PAIR, HARBOUR]]));
  });

  it("a twin the art director's plan names itself stays its choice, vehicle or none", () => {
    const twin: PlanSet = { key: TWIN, name: 'Depot roof', description: ROOF_PLANNED, reuse: true, shots: ['SH030'] };
    const rows = library([{ key: TWIN, name: 'Depot roof', description: ROOF_BARE }]);
    const before = plan({ sets: [twin, hangar()] });
    const r = setsStaged(before, rows, setsCleared(before, rows), [out([TWIN, HAMMER.key])]);
    expect(r.cleared.plan.sets[0]).toEqual({ ...twin, without: ['helicopter'], own: [HELI.key] });
    expect(r.cleared.notes).toEqual([]);
    expect(r.outputs.map(setsOf)).toEqual([[TWIN]]);
    // Named beside the set it is the twin of: the scenes stay in the twin, where the plan has them.
    const both = plan({ sets: [roof(), hangar(), twin] });
    const merged = setsCleared(both, rows);
    const kept = setsStaged(both, rows, merged, [out([TWIN], [ROOF])]);
    expect(kept.cleared).toBe(merged);
    expect(kept.outputs.map(setsOf)).toEqual([[TWIN, TWIN]]);
  });
});

describe('a twin that cannot be had: the set goes back to the picture the library has (KI-803)', () => {
  it("the story is staged in the set's own picture, the vehicle in it, and says why", () => {
    const before = plan();
    const staged = setsStaged(before, library(), setsCleared(before, library()), [out([TWIN, HELI.key], [HANGAR]), out([ROOF, HELI.key])]);
    const back = setsUnpainted(before, library(), staged, new Set([TWIN]))!;
    expect(back.cleared.plan.sets).toBe(before.sets);
    expect(back.cleared.renamed.size).toBe(0);
    expect(back.cleared.cleared.size).toBe(0);
    expect(back.cleared.own.size).toBe(0);
    expect(back.cleared.notes).toEqual([`set ${ROOF} has a helicopter painted in and the story casts its own, but the place could not be painted without it: the set is left as it is (KI-803)`]);
    expect(back.outputs.map(setsOf)).toEqual([[ROOF, HANGAR], [ROOF]]);
    // A later answer that still names the twin is staged in the set.
    expect(back.keys).toEqual(new Map([[TWIN, ROOF]]));
    // Nothing to go back from: a set that is no twin made here.
    expect(setsUnpainted(before, library(), staged, new Set([HANGAR, 'set-something-else']))).toBeNull();
    expect(setsUnpainted(before, library(), staged, new Set())).toBeNull();
  });

  it('after a set was already staged in another twin: every key an answer may name leads back to the set', () => {
    const HARBOUR = 'set-harbour';
    const PAIR = 'set-harbour-no-boat-bus-or-lorry';
    const ONE = 'set-harbour-no-boat';
    const harbour: PlanSet = { key: HARBOUR, name: 'Harbour', description: 'A grey harbour at dawn.', reuse: true, shots: ['SH001'] };
    const rows = lib({ key: HARBOUR, name: 'Harbour', description: 'A harbour with a fishing boat at the quay and a lorry on the dock' });
    const before = plan({ props: [LORRY, BOAT], sets: [harbour] });
    const staged = setsStaged(before, rows, setsCleared(before, rows), [out([PAIR, BOAT.key])]);
    expect(staged.keys).toEqual(new Map([[HARBOUR, ONE], [PAIR, ONE]]));
    const back = setsUnpainted(before, rows, staged, new Set([ONE]))!;
    expect(back.cleared.plan.sets).toBe(before.sets);
    expect(back.cleared.notes).toEqual([
      `set ${HARBOUR} has a lorry painted in and the story casts its own, but no shot stages it there: the set is left as it is (KI-803)`,
      `set ${HARBOUR} has a boat painted in and the story casts its own, but the place could not be painted without it: the set is left as it is (KI-803)`,
    ]);
    expect(back.keys).toEqual(new Map([[ONE, HARBOUR], [PAIR, HARBOUR]]));
    expect(back.outputs.map(setsOf)).toEqual([[HARBOUR]]);
  });
});

describe("the story's own vehicle that cannot be drawn: its place keeps the one painted in (KI-803, the second review)", () => {
  it('a twin made here: the set goes back to the picture the library has, before any set is painted', () => {
    const before = plan();
    const staged = setsStaged(before, library(), setsCleared(before, library()), [out([TWIN, HELI.key], [HANGAR]), out([ROOF, HELI.key])]);
    const back = setsUndrawn(before, library(), staged, new Set([HELI.key]))!;
    expect(back.cleared.plan.sets).toBe(before.sets);
    expect(back.cleared.cleared.size).toBe(0);
    expect(back.cleared.notes).toEqual([`set ${ROOF} has a helicopter painted in and the story casts its own, but the story's own could not be drawn: the set is left as it is (KI-803)`]);
    expect(back.outputs.map(setsOf)).toEqual([[ROOF, HANGAR], [ROOF]]);
    expect(back.keys).toEqual(new Map([[TWIN, ROOF]]));
    // Another prop missing, or none: nothing to go back from.
    expect(setsUndrawn(before, library(), staged, new Set([HAMMER.key]))).toBeNull();
    expect(setsUndrawn(before, library(), staged, new Set())).toBeNull();
  });

  it('a set this render paints keeps its vehicle in its words; a kind still drawn stays cleared', () => {
    const LANE = 'set-quiet-lane';
    const lane: PlanSet = { key: LANE, name: 'Quiet lane', description: 'A quiet lane behind the depot, a white van by the kerb and a red car at the corner.', reuse: false, shots: ['SH001'] };
    const CAR: PlanProp = { key: 'the-car', name: 'The red car', description: 'A small red hatchback', reuse: false, sizeVsPerson: 0.8, large: true };
    const before = plan({ props: [VAN, CAR], sets: [lane] });
    const staged = setsStaged(before, lib(), setsCleared(before, lib()), [out([LANE, VAN.key, CAR.key])]);
    expect(staged.cleared.cleared.get(LANE)).toEqual(['car', 'van']);
    const back = setsUndrawn(before, lib(), staged, new Set([VAN.key]))!;
    expect(back.cleared.plan.sets[0]).toMatchObject({ key: LANE, description: 'A quiet lane behind the depot, a white van by the kerb.', without: ['car'], own: [CAR.key] });
    expect(back.cleared.notes).toEqual([
      `set ${LANE} is described with a van in it and the story casts its own, but the story's own could not be drawn: it is left in the place's description (KI-803)`,
      `set ${LANE} was described with a car in it, and the story casts its own: it is painted without it (KI-803)`,
    ]);
    // A picture the library already has without the vehicle (a twin the plan names) has none to go back to.
    const named = plan({ sets: [roof({ key: TWIN })] });
    const rows = library([{ key: TWIN, name: 'Depot roof', description: ROOF_BARE }]);
    const kept = setsStaged(named, rows, setsCleared(named, rows), [out([TWIN, HELI.key])]);
    expect(kept.cleared.cleared.get(TWIN)).toEqual(['helicopter']);
    expect(setsUndrawn(named, rows, kept, new Set([HELI.key]))).toBeNull();
  });
});

describe('what the builder knows of the places cleared (KI-803)', () => {
  const PLATFORM = 'set-platform';
  const platform: PlanSet = { key: PLATFORM, name: 'Platform', description: 'A long platform under a glass roof.', reuse: true, shots: ['SH001'] };
  const rows = lib({ key: PLATFORM, name: 'Platform', description: 'A long platform under a glass roof with a steam train at the buffers' }, { key: 'set-depot', name: 'Depot', description: 'A depot with a bus and a lorry' });

  it("the one thing of each kind a set's words have in its picture, by the words it is painted from", () => {
    const yard: PlanSet = { key: 'set-yard', name: 'Yard', description: 'A yard with a tractor by the gate', reuse: false, shots: ['SH002'] };
    const depot: PlanSet = { key: 'set-depot', name: 'Depot', description: 'A depot.', reuse: true, shots: ['SH003'] };
    expect(setsDescribed({ sets: [platform, yard, depot, hangar()] }, { sets: [...rows.sets, ...library().sets] })).toEqual(
      new Map([
        [PLATFORM, new Map([['bus or lorry', 'train']])],
        ['set-yard', new Map([['bus or lorry', 'tractor']])],
        [HANGAR, new Map([['helicopter', 'helicopter']])],
      ]),
    );
  });

  it("the story's props that are a cleared place's own, and each set's things, by their pictures", () => {
    const before = plan({ props: [TRAIN, ENGINE, HAMMER], sets: [platform] });
    const cleared = setsCleared(before, rows);
    const places = placesWith(cleared.plan, cleared, rows);
    const T = 'set-platform-no-bus-or-lorry';
    expect(places.parked).toEqual(new Map([[spritePath.set(T), new Set([spritePath.prop(TRAIN.key)])]]));
    expect(places.things).toEqual(new Map([[spritePath.prop(TRAIN.key), 'train'], [spritePath.prop(ENGINE.key), 'fire engine']]));
    // The twin's words have no train: nothing is described of it.
    expect(places.described).toBeUndefined();
    // Left as it is (no library given: a channel that places no vehicles by rule): the plan's places alone.
    const plain = placesWith(before, null, null);
    expect(plain.parked).toBeUndefined();
    expect(plain.described).toBeUndefined();
    expect(placesWith(before, null, rows).described).toEqual(new Map([[spritePath.set(PLATFORM), new Map([['bus or lorry', 'train']])]]));
  });

  it('a vehicle that is another thing than the one painted in may stand there; the same thing is left out, as before', () => {
    const stage = (...sprites: string[]) => ({ set: { background: spritePath.set(PLATFORM) }, props: sprites.map((sprite, i) => ({ id: `p${i + 1}`, sprite })) }) as unknown as RenderStageParams;
    const before = plan({ props: [TRAIN, ENGINE], sets: [platform] });
    const places = placesWith(before, null, rows);
    const fit = (p: RenderStageParams, o: { described?: boolean; painted?: string[] | null } = {}) =>
      vehiclesThatFit(p, { room: false, painted: o.painted === null ? undefined : (o.painted ?? ['steam train', 'bench']), vehicles: places.vehicles, things: places.things, ...(o.described === false ? {} : { described: places.described?.get(spritePath.set(PLATFORM)) }) });
    const both = stage(spritePath.prop(TRAIN.key), spritePath.prop(ENGINE.key));
    const r = fit(both);
    expect(r.params.props.map((p) => p.id)).toEqual(['p2']);
    expect(r.notes).toEqual(['prop p1 left out: the set already has its bus or lorry painted in']);
    // Without the set's words (a picture nothing is known of), by kind alone, as before.
    expect(fit(both, { described: false }).params.props).toEqual([]);
    // Not read for its vehicles: the train its words have is in the picture, and the fire engine is not it.
    const unread = fit(both, { painted: null });
    expect(unread.params.props.map((p) => p.id)).toEqual(['p2']);
    expect(unread.notes).toEqual(['prop p1 left out: the set already has its bus or lorry painted in']);
    // Read with no train found in it (the painter left it out): both stand there, whatever its words say.
    expect(fit(both, { painted: ['bench'] }).params).toBe(both);
    // Nothing in its words and nothing in its reading: both stand there.
    expect(fit(both, { described: false, painted: ['bench'] }).params).toBe(both);
  });

  it('a picture made without a vehicle that shows one all the same is said', () => {
    const cleared = setsCleared(plan(), library());
    expect(stillPainted(cleared, () => ['glass pyramid', 'vent'])).toEqual([]);
    expect(stillPainted(cleared, (key) => (key === TWIN ? ['glass pyramid', 'parked helicopter'] : []))).toEqual([
      `set ${TWIN} was made without a helicopter of the story's, but its picture shows one: the story's own is left out of it, as where one is painted in (KI-803)`,
    ]);
    expect(stillPainted(null, () => ['helicopter'])).toEqual([]);
  });
});
