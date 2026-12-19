import { sayWhatGuide } from '@docengine/channel';
import { ChannelStyleGuideContent, NewChannelGuideContent, RenderStageParams, STAGE_SHAPE_KINDS, historyEconomicsGuide, type StageActor } from '@docengine/core';
import { describe, expect, it } from 'vitest';
import { SAY_WHAT_FIXTURE } from '../bench/fixtures.ts';
import { buildScenes } from './build.ts';
import { UNDER_FLOOR, floorNamed, floorUnder, floorWords, onFloor, restsInPicture, surfacesAt } from './floors.ts';
import { continuousFraming, framingAfter } from './framing.ts';
import { placeOfSet } from './place.ts';
import { checkNewCast, choreographed, stageFromChoreography, type PlannedScene } from './plan.ts';
import { FLOOR_STAGING_RULE, SET_BRIEF_CHARS, castBrief, choreographySystemPrompt, planBrief } from './prompts.ts';
import { SceneOutput } from './schemas.ts';
import type { CastIndex } from './types.ts';
import { FLOOR_Y } from './rules.ts';
import { groundedSurfaces, stagingProblems, tableRiseOf, type CheckedScene } from './staging.ts';
import { FLOORS_LINE, MAX_FLOORS, SURFACES_MAX_TOKENS, SurfacesOutput, cleanSurfaces, storedSurfaces, surfacesClearSystemPrompt, type Floor, type SetSurfaces, type Stand } from './surfaces.ts';

/**
 * KI-781: a stand for each floor of a set. Story 1's depot is drawn cut open: cash cages on its upper floor, the
 * counting room in the middle, the vault in its basement. At least ten of its twenty shots there happen on a floor
 * other than the counting room's, and with one floor line per set each was staged in the counting room: the chainsaw
 * at a cage's padlock with no cage in the picture, the staff's long wait by the vault among the counting tables.
 */

const DEPOT = 'cast/sets/set-depot-cutaway-counting-centre-in-the.png';
/** The depot as its picture has it (story 1's gridded set): the counting room, the left cage platform, the basement. */
const MAIN: Stand = { y: 0.58, x0: 0.3, x1: 0.69, person: 0.15, label: 'the counting room with the tables' };
const CAGES: Floor = { y: 0.46, x0: 0.08, x1: 0.33, person: 0.14, label: 'the upper floor with the cash cages' };
const VAULT: Floor = { y: 0.93, x0: 0.29, x1: 0.75, person: 0.16, label: 'the basement with the vault door' };
const depot: SetSurfaces = {
  floorY: 0.58,
  surfaces: [
    { label: 'counting table', y: 0.52, x0: 0.42, x1: 0.56 },
    { label: 'bench by the cages', y: 0.42, x0: 0.12, x1: 0.3 },
    { label: 'crate stack', y: 0.86, x0: 0.3, x1: 0.4 },
    { label: 'high crate', y: 0.75, x0: 0.3, x1: 0.4 },
  ],
  keepClear: [],
  stand: MAIN,
  floors: [CAGES, VAULT],
};
const MS = 4000;

const actor = (id: string, x: number, o: Partial<StageActor> = {}): StageActor => ({
  id,
  poses: [{ atMs: 0, sprite: `cast/characters/${id}/base.png` }],
  x,
  y: FLOOR_Y,
  height: 0.55,
  enter: { atMs: 0, from: 'none' },
  hops: [],
  talk: [],
  zIndex: 10,
  ...o,
});
const stage = (o: Partial<RenderStageParams> = {}): RenderStageParams =>
  RenderStageParams.parse({ set: { background: DEPOT, colour: '#ffffff' }, actors: [], props: [], pops: [], shapes: [], camera: { keys: [{ atMs: 0, zoom: 1, x: 0, y: 0, ease: 'smooth' }] }, effects: [], ...o });

describe("the set's reading names its other floors (KI-781)", () => {
  it('the cut-out cartoon asks for them in one more line; a set read before without them is read again once', () => {
    expect(surfacesClearSystemPrompt()).toContain(`\n${FLOORS_LINE}\n`);
    expect(FLOORS_LINE).toMatch(/^- floors: the OTHER floors or raised levels in this picture/);
    expect(FLOORS_LINE).toContain('"the basement with the vault door"');
    const answer = { floorY: 0.9, surfaces: [], keepClear: [], stand: MAIN, floors: [CAGES, VAULT] };
    expect(SurfacesOutput.safeParse(answer).success).toBe(true);
    expect(SurfacesOutput.safeParse({ ...answer, floors: [{ ...CAGES, label: undefined }] }).success).toBe(false);
    expect(storedSurfaces({ floorY: 0.58, surfaces: [], keepClear: [], stand: MAIN }, true)).toBeNull();
    expect(storedSurfaces({ ...depot, solids: [] }, true)).toEqual({ ...depot, solids: [] });
    // A render that does not ask for floors takes a reading without them.
    expect(storedSurfaces({ floorY: 0.58, surfaces: [] }, false)).toEqual({ floorY: 0.58, surfaces: [] });
  });

  it('keeps each plausible floor with its name; never the stand again, a floor twice, a nameless one, or one without a stand', () => {
    const read = (floors: SurfacesOutput['floors'], stand: SurfacesOutput['stand'] = MAIN) => cleanSurfaces({ floorY: 0.9, surfaces: [], keepClear: [], stand, floors });
    expect(read([{ ...CAGES, label: '  the upper   floor with the cash cages ' }, VAULT]).floors).toEqual([CAGES, VAULT]);
    expect(read([{ ...VAULT, label: 'x'.repeat(100) }]).floors).toEqual([{ ...VAULT, label: 'x'.repeat(80) }]);
    // The stand read again (its feet line within 0.03, most of its stretch), a floor twice, implausible numbers, no name.
    expect(read([{ ...MAIN, y: 0.6, label: 'the counting floor' }, CAGES, { ...CAGES, y: 0.47, label: 'the cage platform' }, { ...VAULT, person: 0.95 }, { ...VAULT, label: ' ' }]).floors).toEqual([CAGES]);
    // At most MAX_FLOORS.
    const many = [0.3, 0.4, 0.8, 0.9].map((y, i) => ({ y, x0: 0.1, x1: 0.5, person: 0.1, label: `floor ${i}` }));
    expect(read(many).floors).toHaveLength(MAX_FLOORS);
    // No stand: no other floor either.
    expect(read([CAGES], null).floors).toEqual([]);
    // Never asked: no floors key at all.
    expect('floors' in cleanSurfaces({ floorY: 0.9, surfaces: [], keepClear: [], stand: MAIN })).toBe(false);
    // The stand keeps its own name where the reading gives one.
    expect(read([]).stand).toEqual(MAIN);
  });

  it('has room to answer for the busiest set, and to think first (KI-869: render 5 cut the depot off at 2,000)', () => {
    // The longest answer the schema allows: every list full, every name at its longest, every number long.
    const n = 0.123456789;
    const name = (max: number) => 'w'.repeat(max);
    const longest = {
      floorY: n,
      surfaces: Array.from({ length: 8 }, () => ({ label: name(60), y: n, x0: n, x1: n })),
      keepClear: Array.from({ length: 4 }, () => ({ label: name(60), x0: n, x1: n, box: { x0: n, y0: n, x1: n, y1: n } })),
      stand: { label: name(120), y: n, x0: n, x1: n, person: n },
      floors: Array.from({ length: 6 }, () => ({ label: name(120), y: n, x0: n, x1: n, person: n })),
      solids: Array.from({ length: 8 }, () => ({ label: name(60), y: n, x0: n, x1: n })),
    };
    expect(SurfacesOutput.safeParse(longest).success).toBe(true);
    // A token is about four characters of JSON; three is the cautious count. The answer takes under a third of the
    // room, the rest is the model's thinking before it.
    const tokens = Math.ceil(JSON.stringify(longest, null, 2).length / 3);
    expect(tokens).toBeLessThan(SURFACES_MAX_TOKENS / 3);
    expect(SURFACES_MAX_TOKENS).toBeGreaterThan(2000);
  });
});

describe('the floor a scene names is found by its words (KI-781)', () => {
  it("a name's words: articles, the word floor and its like left out, singular, up and down said one way", () => {
    expect([...floorWords("The judge's raised benches")]).toEqual(['judge', 'raised', 'bench']);
    expect([...floorWords('downstairs in the cellar')]).toEqual(['lower']);
    expect([...floorWords('the upper floor with the cash cages')]).toEqual(['upper', 'cash', 'cage']);
    expect([...floorWords('the floor')]).toEqual([]);
  });

  it("story 1's depot: the vault, the cash cages, the counting centre, as the staging names them", () => {
    expect(floorNamed(depot, 'the vault')).toBe(VAULT);
    expect(floorNamed(depot, 'downstairs by the vault')).toBe(VAULT);
    expect(floorNamed(depot, 'the underground vault')).toBe(VAULT);
    expect(floorNamed(depot, 'the cash cages')).toBe(CAGES);
    expect(floorNamed(depot, 'upstairs')).toBe(CAGES);
    expect(floorNamed(depot, 'the counting centre')).toBe('main');
    // Its own label, in any case.
    expect(floorNamed(depot, CAGES.label)).toBe(CAGES);
    expect(floorNamed(depot, 'The Basement With The Vault Door')).toBe(VAULT);
    expect(floorNamed(depot, MAIN.label!)).toBe('main');
    // A name that means none of them, no name, a set with one floor: none.
    expect(floorNamed(depot, 'the roof')).toBeNull();
    expect(floorNamed(depot, '  ')).toBeNull();
    expect(floorNamed(depot, undefined)).toBeNull();
    expect(floorNamed({ ...depot, floors: [] }, 'the vault')).toBeNull();
    expect(floorNamed({ floorY: 0.9, surfaces: [] }, 'the vault')).toBeNull();
    expect(floorNamed(null, 'the vault')).toBeNull();
  });

  it('a word every floor has counts for less; a tie is the main floor', () => {
    const hall: SetSurfaces = { floorY: 0.8, surfaces: [], stand: { y: 0.8, x0: 0.1, x1: 0.9, person: 0.2, label: 'the hall with the long tables' }, floors: [{ y: 0.5, x0: 0.3, x1: 0.7, person: 0.18, label: 'the stage with the tables' }] };
    expect(floorNamed(hall, 'the tables')).toBe('main');
    expect(floorNamed(hall, 'the tables on the stage')).toBe(hall.floors![0]);
    expect(floorNamed(hall, 'the long tables')).toBe('main');
  });

  it('an upper floor drawn in two parts: a name that fits both is the first the reading gave, one that says which side is that side', () => {
    const left: Floor = { ...CAGES, label: 'the upper floor with the cash cage on the left' };
    const right: Floor = { y: 0.46, x0: 0.7, x1: 0.9, person: 0.14, label: 'the upper floor with the cash cage on the right' };
    const two: SetSurfaces = { ...depot, floors: [left, right, VAULT] };
    expect(floorNamed(two, 'the cash cages above')).toBe(left);
    expect(floorNamed(two, 'the cash cage on the right')).toBe(right);
    expect(floorNamed(two, 'the underground vault')).toBe(VAULT);
    expect(floorNamed(two, 'the counting centre')).toBe('main');
  });

  it('a name that says above or below is a floor drawn above or below the main one, whatever its label names', () => {
    // The basement's label has the door; the corridors are upstairs.
    expect(floorNamed(depot, 'the corridors with steel doors above')).toBe(CAGES);
    expect(floorNamed(depot, 'the upper corridor')).toBe(CAGES);
    expect(floorNamed(depot, 'the steel doors')).toBe(VAULT);
    expect(floorNamed(depot, 'the stairs down to the cellar')).toBe(VAULT);
    // Both, or a level the set does not have: as the words say (a tie here: the first the reading listed).
    expect(floorNamed(depot, 'from the cages above to the vault below')).toBe(CAGES);
    expect(floorNamed(depot, 'from the counting room above to the vault below')).toBe(VAULT);
    const hall: SetSurfaces = { floorY: 0.8, surfaces: [], stand: { y: 0.8, x0: 0.1, x1: 0.9, person: 0.2, label: 'the hall' }, floors: [{ y: 0.5, x0: 0.3, x1: 0.7, person: 0.18, label: 'the stage' }] };
    expect(floorNamed(hall, 'the cellar')).toBeNull();
    expect(floorNamed(hall, 'up on the stage')).toBe(hall.floors![0]);
    expect(floorNamed(hall, 'upstairs')).toBe(hall.floors![0]);
  });
});

describe('a set seen from one of its floors (KI-781)', () => {
  it('a surface stands on the nearest floor under it across its stretch', () => {
    expect(depot.surfaces.map((x) => floorUnder(x, depot))).toEqual([-1, 0, 1, 1]);
    expect(floorUnder({ label: 'under it all', y: VAULT.y + UNDER_FLOOR + 0.01, x0: 0.3, x1: 0.4 }, depot)).toBeNull();
    // Read a little under a floor's line (its own rounding), it still stands on that floor.
    expect(floorUnder({ label: 'table', y: MAIN.y + 0.01, x0: 0.4, x1: 0.5 }, depot)).toBe(-1);
  });

  it("each floor's view: its feet line, its stand, and only the surfaces standing on it; a view of a view is itself", () => {
    const vault = onFloor(depot, VAULT.label)!;
    expect(vault).toEqual({ floorY: 0.93, surfaces: [depot.surfaces[2], depot.surfaces[3]], keepClear: [], stand: VAULT });
    expect(onFloor(vault, VAULT.label)).toBe(vault);
    expect(onFloor(depot, CAGES.label)).toEqual({ floorY: 0.46, surfaces: [depot.surfaces[1]], keepClear: [], stand: CAGES });
    // The main floor: no floor named, or one the set does not have.
    const main = { floorY: 0.58, surfaces: [depot.surfaces[0]], keepClear: [], stand: MAIN };
    expect(onFloor(depot, undefined)).toEqual(main);
    expect(onFloor(depot, 'the roof')).toEqual(main);
    // A set with one floor, or none read, is as read.
    const one = { ...depot, floors: [] };
    expect(onFloor(one, VAULT.label)).toBe(one);
    expect(onFloor(null, VAULT.label)).toBeNull();
    expect(surfacesAt(new Map([[DEPOT, depot]]), { background: DEPOT, floor: VAULT.label })).toEqual(vault);
    expect(surfacesAt(new Map([[DEPOT, depot]]), { background: 'elsewhere.png' })).toBeNull();
  });

  it("where props are grounded, a table is kept on whichever floor it stands on, within the rise of that floor's people", () => {
    // The high crate is 0.18 over the basement floor, where a person is 0.16 tall: a shelf, not a table.
    expect(groundedSurfaces(depot)!.surfaces.map((s) => s.label)).toEqual(['counting table', 'bench by the cages', 'crate stack']);
    expect(VAULT.y - 0.75).toBeGreaterThan(tableRiseOf({ stand: VAULT }));
    // A set with one floor keeps its rule (KI-694): nothing under its people's feet line.
    expect(groundedSurfaces({ ...depot, floors: [] })!.surfaces.map((s) => s.label)).toEqual(['counting table']);
  });

  it("the precheck finds a prop set down in the basement on the floor there, where the scene is in the basement", () => {
    const shots = SAY_WHAT_FIXTURE.shots.map((s) => ({ ...s }));
    const sack = (floor?: string) =>
      stage({
        set: { background: DEPOT, colour: '#ffffff', ...(floor ? { floor } : {}) },
        actors: [actor('staff', 0.5, { y: 0.93, height: 0.16 })],
        props: [{ id: 'sack', sprite: 'cast/props/cash-sack.png', height: 0.04, keys: [{ atMs: 0, x: 0.6, y: 0.93 - 0.02, rotation: 0 }], arc: 0, zIndex: 9, placement: 'rests' }],
      });
    const scene = (p: RenderStageParams): CheckedScene => ({ id: 'SH002', shotKey: 'SH002', startMs: 0, endMs: MS, template: 'stage', params: p });
    const rules = { people: true, pops: false, grounded: true };
    const surfaces = new Map([[DEPOT, groundedSurfaces(depot)]]);
    expect(stagingProblems({ rules, scenes: [scene(sack(VAULT.label))], shots, surfaces })).toEqual([]);
    expect(stagingProblems({ rules, scenes: [scene(sack())], shots, surfaces }).map((x) => x.check)).toEqual(['props-grounded']);
  });

  it("a large object stands where its picture has it whichever floor the scene is on; a small thing is held to the scene's own floor (KI-803)", () => {
    const VAN = 'cast/props/van.png';
    const SACK = 'cast/props/cash-sack.png';
    const large = { sprites: new Set([VAN]), maxHeight: 0.9 };
    const surfaces = new Map([[DEPOT, groundedSurfaces(depot)]]);
    const full = surfaces.get(DEPOT)!;
    const thing = (sprite: string, x: number, bottom: number, height = 0.1) => ({ id: 'p1', sprite, height, keys: [{ atMs: 0, x, y: bottom - height / 2, rotation: 0 }], arc: 0, zIndex: 9, placement: 'rests' as const });
    // The scene's people are up in the counting room; the thing is down on the basement's floor line.
    const upstairs = (prop: ReturnType<typeof thing>) => stage({ actors: [actor('staff', 0.5, { y: MAIN.y, height: 0.15 })], props: [prop] });
    const rests = (p: RenderStageParams, max?: number) => restsInPicture(p, p.props[0]!, surfacesAt(surfaces, p.set), full, max, large);
    expect(rests(upstairs(thing(VAN, 0.5, VAULT.y)))).toBe(true);
    expect(rests(upstairs(thing(VAN, 0.5, MAIN.y)))).toBe(true);
    // Not past the ends of that floor's stretch, in mid-air between the floors, or larger than a large object may be.
    expect(rests(upstairs(thing(VAN, 0.1, VAULT.y)))).toBe(false);
    expect(rests(upstairs(thing(VAN, 0.5, 0.75)))).toBe(false);
    expect(rests(upstairs(thing(VAN, 0.5, VAULT.y, 0.95)))).toBe(false);
    // Within its reading's rounding of the ends of that floor's stretch; and on its way out of the frame along that floor (it drives off from where it stood there).
    expect(rests(upstairs(thing(VAN, VAULT.x1 + 0.03, VAULT.y)))).toBe(true);
    expect(rests(upstairs(thing(VAN, VAULT.x1 + 0.07, VAULT.y)))).toBe(false);
    const off = { ...thing(VAN, 0.5, VAULT.y), placement: 'moves' } as unknown as ReturnType<typeof thing>;
    off.keys.push({ atMs: 3000, x: 1.3, y: VAULT.y - 0.05, rotation: 0 });
    expect(rests(upstairs(off))).toBe(true);
    // A sack is its scene's: down in the basement it is not the counting room's (KI-781). Where the large are not named, nothing is.
    expect(rests(upstairs(thing(SACK, 0.5, VAULT.y, 0.04)))).toBe(false);
    expect(restsInPicture(upstairs(thing(VAN, 0.5, VAULT.y)), thing(VAN, 0.5, VAULT.y), surfacesAt(surfaces, { background: DEPOT }), full)).toBe(false);
    // A set of one floor is as it was read: on its floor, or not.
    const flat = { ...depot, floors: [] };
    expect(restsInPicture(upstairs(thing(VAN, 0.5, VAULT.y)), thing(VAN, 0.5, VAULT.y), flat, flat, undefined, large)).toBe(false);
    expect(restsInPicture(upstairs(thing(VAN, 0.5, MAIN.y)), thing(VAN, 0.5, MAIN.y), flat, flat, undefined, large)).toBe(true);
    // The check that reads the built scene says the same as the builder that keeps it there: nothing to stage again.
    const shots = SAY_WHAT_FIXTURE.shots.map((s) => ({ ...s }));
    const scene = (p: RenderStageParams): CheckedScene => ({ id: 'SH002', shotKey: 'SH002', startMs: 0, endMs: MS, template: 'stage', params: p });
    const rules = { people: true, pops: false, grounded: true };
    expect(stagingProblems({ rules, scenes: [scene(upstairs(thing(VAN, 0.5, VAULT.y)))], shots, surfaces, large })).toEqual([]);
    expect(stagingProblems({ rules, scenes: [scene(upstairs(thing(VAN, 0.5, 0.75)))], shots, surfaces, large }).map((x) => x.check)).toEqual(['props-grounded']);
    expect(stagingProblems({ rules, scenes: [scene(upstairs(thing(VAN, 0.1, VAULT.y)))], shots, surfaces, large }).map((x) => x.check)).toEqual(['props-grounded']);
  });
});

describe('a floor is a place of its own (KI-781)', () => {
  it("its key: the set's picture, and its floor where it names one", () => {
    expect(placeOfSet({ background: DEPOT })).toBe(DEPOT);
    expect(placeOfSet({ background: DEPOT, floor: CAGES.label })).toBe(`${DEPOT}#floor:${CAGES.label}`);
    expect(placeOfSet({ background: DEPOT, floor: VAULT.label })).not.toBe(placeOfSet({ background: DEPOT, floor: CAGES.label }));
    expect(placeOfSet({ colour: '#fff' } as { background?: string })).toBeNull();
    expect(placeOfSet({ background: '' })).toBeNull();
    expect(placeOfSet(undefined)).toBeNull();
  });

  const planned = (id: string, i: number, actors: StageActor[], floor?: string): PlannedScene => {
    const params = stage({ set: { background: DEPOT, colour: '#ffffff', ...(floor ? { floor } : {}) }, actors });
    return { id, shotKey: id, startMs: i * MS, endMs: (i + 1) * MS, template: 'stage', params, source: 'choreography', notes: [], needs: [], fallback: { params, needs: [] }, fallbackReasons: [] };
  };
  const build = (cagesFloor: string | undefined) =>
    buildScenes({
      planned: [planned('SH039', 0, [actor('robber-a', 0.45), actor('robber-b', 0.62)], cagesFloor), planned('SH040', 1, [actor('robber-a', 0.5)])],
      has: () => true,
      anchorPath: null,
      ambient: new Map(),
      surfaces: new Map([[DEPOT, groundedSurfaces(depot)]]),
      maxHold: 60_000,
      motion: 'calm',
      grounded: true,
      spriteAspect: () => 0.5,
      places: { rooms: new Map(), vehicles: new Map() },
    });

  it("stands a scene's people on the floor its staging named, at that floor's scale, the camera on them", () => {
    const built = build('the cash cages');
    const [cages, main] = built.final.map((x) => x.params as RenderStageParams);
    expect(cages!.set.floor).toBe(CAGES.label);
    expect(cages!.actors.map((a) => [a.y, a.height])).toEqual([
      [CAGES.y, CAGES.person],
      [CAGES.y, CAGES.person],
    ]);
    for (const a of cages!.actors) {
      expect(a.x).toBeGreaterThanOrEqual(CAGES.x0);
      expect(a.x).toBeLessThanOrEqual(CAGES.x1);
    }
    // On screen: the camera looks up at the cage floor and in close.
    const c = cages!.camera.keys[0]!;
    const feet = 0.5 + (CAGES.y - (0.5 + c.y)) * c.zoom;
    expect(c.zoom).toBeGreaterThan(1.5);
    expect(feet).toBeGreaterThan(0.5);
    expect(feet).toBeLessThan(1);
    expect(built.reports[0]!.notes).toContain(`on the set's floor "${CAGES.label}", which the staging named "the cash cages" (KI-781)`);
    // The next shot, on the main floor: its people on the counting room's floor line, at its scale.
    expect(main!.set.floor).toBeUndefined();
    expect(main!.actors.map((a) => [a.y, a.height])).toEqual([[MAIN.y, MAIN.person]]);
  });

  it('a cut from one floor to another is a cut to another place: no one walks off for it', () => {
    // On one floor, the robber the next shot does not show walks off before the cut (KI-736)...
    const one = build(undefined).final[0]!.params as RenderStageParams;
    expect(one.actors.find((a) => a.id === 'robber-b')!.exit).toBeDefined();
    // ...on the cage floor, the next shot is another place: he stays at the cage.
    const two = build('the cash cages').final[0]!.params as RenderStageParams;
    expect(two.actors.find((a) => a.id === 'robber-b')!.exit).toBeUndefined();
  });

  it('a floor the set does not have is its main floor, and says so', () => {
    const built = build('the roof');
    const p = built.final[0]!.params as RenderStageParams;
    expect(p.set.floor).toBeUndefined();
    expect(p.actors.every((a) => a.y === MAIN.y)).toBe(true);
    expect(built.reports[0]!.notes).toContain(`on the set's main floor: none of its floors is the staging's "the roof" (KI-781)`);
  });
});

describe('the staging names the floor of a set with several (KI-781)', () => {
  const sayWhat = ChannelStyleGuideContent.parse(NewChannelGuideContent.parse(sayWhatGuide()));

  it("Say What?'s choreographer is told the rule; a channel without the cut-out cartoon's staging is not", () => {
    expect(choreographySystemPrompt(sayWhat)).toContain(FLOOR_STAGING_RULE);
    expect(FLOOR_STAGING_RULE).toMatch(/^- A SET WITH SEVERAL FLOORS/);
    expect(FLOOR_STAGING_RULE).toContain('in every scene in that set');
    expect(choreographySystemPrompt(historyEconomicsGuide('2026-12-01T00:00:00.000Z'))).not.toContain('SEVERAL FLOORS');
  });

  it("the brief gives enough of a set's description to say its floors: story 1's depot no longer loses its vault", () => {
    const description = 'Depot cutaway: corridors with steel doors and a bulletproof office window and cash cages above, counting centre with tables in the middle, a plain waiting room with chairs and a wall clock, stairwell, underground vault with a round door below.';
    expect(description.length).toBeGreaterThan(160);
    expect(description.length).toBeLessThanOrEqual(SET_BRIEF_CHARS);
    const plan = { source: 'ai' as const, period: '2009', characters: [], props: [], sets: [{ key: 'depot', name: 'Depot cutaway', description, reuse: true, shots: ['SH039'] }], notes: [] };
    const none: CastIndex = { characters: [], props: [], sets: [] };
    expect(planBrief(plan, none)).toContain(`- set depot — Depot cutaway: ${description} (shots SH039)`);
    expect(castBrief({ ...none, sets: [{ key: 'depot', name: 'Depot cutaway', description }] })).toContain(`- set depot — Depot cutaway: ${description}`);
  });

  it("the answer may name it (or not); the scene's set carries the name for the builder, never on an insert card", () => {
    const fx = SAY_WHAT_FIXTURE;
    const shot = fx.shots.find(choreographed)!;
    const library: CastIndex = { characters: [], props: [], sets: [{ key: 'depot', name: 'Depot', description: 'a depot drawn cut open' }] };
    const ctx = { subjects: fx.subjects, words: fx.words, cast: library, guide: sayWhat };
    const scene = (floor: string | null | undefined): SceneOutput => ({ shotKey: shot.key, set: 'depot', colour: null, actors: [], props: [], pops: [], shapes: [], camera: [], ...(floor === undefined ? {} : { floor }) });
    const floorOf = (floor: string | null | undefined) => {
      const r = stageFromChoreography(scene(floor), shot, ctx, checkNewCast({ characters: [], poses: [], props: [], sets: [] }, ctx, []));
      if (!r.ok) throw new Error(r.reasons.join('; '));
      return r.params.set.floor;
    };
    expect(SceneOutput.safeParse(scene('the underground vault')).success).toBe(true);
    expect(SceneOutput.safeParse(scene(null)).success).toBe(true);
    expect(SceneOutput.safeParse(scene(undefined)).success).toBe(true);
    expect(floorOf('  the   underground vault ')).toBe('the underground vault');
    expect(floorOf('x'.repeat(100))).toBe('x'.repeat(80));
    expect(floorOf(null)).toBeUndefined();
    expect(floorOf(undefined)).toBeUndefined();
    expect(floorOf('   ')).toBeUndefined();
    // A scene with no set picture (a plain colour with a shape on it) has no floor.
    const box = { id: 'box', kind: STAGE_SHAPE_KINDS[0], x: 0.5, y: 0.5, w: 0.05, h: 0.05, fill: null, at: null, until: null };
    const bare = stageFromChoreography({ ...scene('the vault'), set: null, shapes: [box] }, shot, ctx, checkNewCast({ characters: [], poses: [], props: [], sets: [] }, ctx, []));
    if (!bare.ok) throw new Error(bare.reasons.join('; '));
    expect(bare.params.set.background).toBeUndefined();
    expect(bare.params.set.floor).toBeUndefined();
  });

  it('the camera is carried on at a cut within one floor only', () => {
    const at = (floor: string | undefined, zoom: number) => stage({ set: { background: DEPOT, colour: '#ffffff', ...(floor ? { floor } : {}) }, camera: { keys: [{ atMs: 0, zoom, x: 0, y: 0, ease: 'smooth' }] } });
    const last = framingAfter(at(CAGES.label, 1.6), MS)!;
    expect(last.place).toBe(placeOfSet({ background: DEPOT, floor: CAGES.label }));
    expect(continuousFraming(at(CAGES.label, 1.65), last).params.camera.keys[0]!.zoom).toBe(1.6);
    expect(continuousFraming(at(undefined, 1.65), last).params.camera.keys[0]!.zoom).toBe(1.65);
  });
});
