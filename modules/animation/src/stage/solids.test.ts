import { RenderStageParams, narratorZone, type ChannelNarrator, type StageActor } from '@docengine/core';
import { SAY_WHAT_NARRATOR, SAY_WHAT_NARRATOR_LIVING, SAY_WHAT_NARRATOR_MODES } from '@docengine/channel';
import { describe, expect, it } from 'vitest';
import { INFORMATION_CHECKS } from '../sfx/checks.ts';
import { buildScenes } from './build.ts';
import { newSlivers, type EdgeThing } from './edges.ts';
import { floorOfSolid, onFloor } from './floors.ts';
import { inSolids, solidsCheck, type InSolid } from './in-solids.ts';
import { actorHalfWidth, holdsEveryoneAt } from './motion.ts';
import { PRESENTER_ROOM, presenterRoom } from './narrator.ts';
import type { PlannedScene } from './plan.ts';
import { FLOOR_Y } from './rules.ts';
import { SOLID_BEHIND, SOLID_MOST, movedInFront, movedIntoSolids, peopleInSolids, solidsAtFeet, solidsStoodIn, spaceActors, spacingFaults, type PaintedSpan } from './spacing.ts';
import { MAX_SOLIDS, SOLIDS_LINE, SURFACES_CLEAR_PROMPT_VERSION, SurfacesOutput, cleanSurfaces, storedSurfaces, surfacesClearSystemPrompt, surfacesSystemPrompt, type Floor, type SetSurfaces, type Solid, type Stand } from './surfaces.ts';

/**
 * KI-709: people are drawn over the set, never behind what is painted in it, so one stood where a solid thing comes
 * forward to their feet (crates stacked on the floor, shelving, stairs, a desk, a dock) is drawn inside it. Render 4
 * rebuilt with the depot's floors stood a robber over the counting room's crates; story 1's newsroom stood a reporter
 * in a desk. The set's reading names its solid things, and people are kept clear of them where there is room.
 */

/** Story 1's depot, drawn cut open: the counting room, the cage platform above on the left, the basement below. */
const MAIN: Stand = { y: 0.58, x0: 0.3, x1: 0.69, person: 0.15, label: 'the counting room with the tables' };
const CAGES: Floor = { y: 0.46, x0: 0.08, x1: 0.33, person: 0.14, label: 'the upper floor with the cash cages' };
const VAULT: Floor = { y: 0.93, x0: 0.29, x1: 0.75, person: 0.16, label: 'the basement with the vault door' };
const CRATES: Solid = { label: 'the crates on the left', y: 0.6, x0: 0.3, x1: 0.37 };
const STAIRS: Solid = { label: 'the stairs down', y: 0.9, x0: 0.62, x1: 0.72 };
const CAGE: Solid = { label: 'the cash cage', y: 0.45, x0: 0.1, x1: 0.2 };
/** Over no floor's stretch: the floor whose feet line its front is nearest. */
const VAN: Solid = { label: 'the van by the wall', y: 0.62, x0: 0.85, x1: 0.95 };
const depot: SetSurfaces = { floorY: 0.58, surfaces: [], keepClear: [], stand: MAIN, floors: [CAGES, VAULT], solids: [CRATES, STAIRS, CAGE, VAN] };

/** One drawing of a person half as wide as tall: 0.3 of the frame tall here, about 0.046 of its width either side. */
const aspect = () => 0.5;
const actor = (id: string, x: number, o: Partial<StageActor> = {}): StageActor => ({ id, poses: [{ atMs: 0, sprite: `cast/characters/${id}/base.png` }], x, y: FLOOR_Y, height: 0.55, enter: { atMs: 0, from: 'none' }, hops: [], talk: [], zIndex: 10, ...o });
const OFFICE = 'cast/sets/office.png';
const stage = (actors: StageActor[], background = OFFICE) =>
  RenderStageParams.parse({ set: { background, colour: '#ffffff' }, actors, props: [], pops: [], shapes: [], camera: { keys: [{ atMs: 0, zoom: 1, x: 0, y: 0, ease: 'smooth' }] }, effects: [] });
/** How much of a person's drawing (centre x, half width w) is over a solid thing, as a share of their width. */
const shareOver = (x: number, w: number, k: Solid) => Math.max(0, Math.min(k.x1, x + w) - Math.max(k.x0, x - w)) / (2 * w);

describe("the set's reading names its solid things (KI-709)", () => {
  it('the cut-out cartoon asks for them in one more line, the last; the call without it is as it was', () => {
    expect(surfacesClearSystemPrompt().endsWith(`\n${SOLIDS_LINE}`)).toBe(true);
    expect(SOLIDS_LINE).toMatch(/^- solids: the SOLID things standing on a floor the story's people stand on/);
    expect(SOLIDS_LINE).toContain('"the stairs down"');
    // Asked from 1.3 on (sets read before are read again once).
    expect(SURFACES_CLEAR_PROMPT_VERSION).toMatch(/-1\.[3-9]-/);
    expect(surfacesSystemPrompt()).not.toContain('solids:');
    const answer = { floorY: 0.9, surfaces: [], keepClear: [], stand: MAIN, floors: [], solids: [CRATES] };
    expect(SurfacesOutput.safeParse(answer).success).toBe(true);
    expect(SurfacesOutput.safeParse({ ...answer, solids: [{ ...CRATES, label: ' ' }] }).success).toBe(false);
    expect(SurfacesOutput.safeParse({ ...answer, solids: [{ ...CRATES, height: 0.2 }] }).success).toBe(false);
  });

  it('keeps each plausible one, tidied; never a post, the floor itself, one up in the sky, more than MAX_SOLIDS, or any without a stand', () => {
    const read = (solids: SurfacesOutput['solids'], stand: SurfacesOutput['stand'] = MAIN) => cleanSurfaces({ floorY: 0.9, surfaces: [], keepClear: [], stand, solids }).solids;
    expect(read([{ label: '  the crates   on the left ', y: 0.6, x0: 0.37, x1: 0.3 }])).toEqual([CRATES]);
    expect(read([{ label: 'the counter', y: 0.95, x0: -0.2, x1: 0.31234 }])).toEqual([{ label: 'the counter', y: 0.95, x0: 0, x1: 0.312 }]);
    // Narrower than a person (a post), over most of the picture (the floor), in its top fifth, under its foot.
    const wrong = [
      { label: 'a post', y: 0.6, x0: 0.5, x1: 0.52 },
      { label: 'the floor', y: 0.6, x0: 0.02, x1: 0.98 },
      { label: 'the sky', y: 0.1, x0: 0.3, x1: 0.5 },
      { label: 'under it', y: 1.2, x0: 0.3, x1: 0.5 },
    ];
    expect(read(wrong)).toEqual([]);
    expect(read(Array.from({ length: 8 }, (_, i) => ({ label: `crate ${i}`, y: 0.6, x0: 0.1 * i, x1: 0.1 * i + 0.05 })))).toHaveLength(MAX_SOLIDS);
    // No stand: nobody stands in the picture.
    expect(read([CRATES], null)).toEqual([]);
    // Never asked: no solids key at all.
    expect('solids' in cleanSurfaces({ floorY: 0.9, surfaces: [], keepClear: [], stand: MAIN })).toBe(false);
  });

  it('a set read before without them is read again once; a render that does not ask takes it as it is', () => {
    const before = { floorY: 0.58, surfaces: [], keepClear: [], stand: MAIN, floors: [] };
    expect(storedSurfaces(before, true)).toBeNull();
    expect(storedSurfaces({ ...before, solids: [CRATES] }, true)).toEqual({ ...before, solids: [CRATES] });
    expect(storedSurfaces(before, false)).toEqual(before);
  });
});

describe('a solid thing stands on one floor of its set (KI-709)', () => {
  it('the floor across its stretch whose feet line its front is nearest; of them all where none is across it', () => {
    expect(depot.solids!.map((x) => floorOfSolid(x, depot))).toEqual([-1, 1, 0, -1]);
    // Its front a little behind that feet line, or in front of it: still that floor's.
    expect(floorOfSolid({ ...STAIRS, y: 0.95 }, depot)).toBe(1);
    expect(floorOfSolid({ ...CRATES, y: 0.55 }, depot)).toBe(-1);
    // A tie is the main floor's; a set with no stand has no floor for it.
    const hall: SetSurfaces = { floorY: 0.6, surfaces: [], stand: { y: 0.6, x0: 0.1, x1: 0.9, person: 0.2 }, floors: [{ y: 0.8, x0: 0.1, x1: 0.9, person: 0.25, label: 'the pit' }] };
    expect(floorOfSolid({ label: 'the rail', y: 0.7, x0: 0.4, x1: 0.5 }, hall)).toBe(-1);
    expect(floorOfSolid(CRATES, { floorY: 0.9, surfaces: [] })).toBeNull();
  });

  it("each floor's view has only the solid things standing on it; a reading without them has none", () => {
    expect(onFloor(depot, VAULT.label)!.solids).toEqual([STAIRS]);
    expect(onFloor(depot, CAGES.label)!.solids).toEqual([CAGE]);
    expect(onFloor(depot, undefined)!.solids).toEqual([CRATES, VAN]);
    const { solids: _solids, ...unread } = depot;
    expect('solids' in onFloor(unread, VAULT.label)!).toBe(false);
  });
});

describe('the solid things at the feet of a floor’s people (KI-709)', () => {
  const at = (solids: Solid[]) => solidsAtFeet({ floorY: MAIN.y, surfaces: [], stand: MAIN, solids });

  it('those whose front comes to within SOLID_BEHIND of a person’s height behind the feet line, or in front of it, the front-most first', () => {
    const desk: Solid = { label: 'the desk', y: 0.62, x0: 0.5, x1: 0.6 };
    expect(at([CRATES, desk])).toEqual([desk, CRATES]);
    const edge = MAIN.y - SOLID_BEHIND * MAIN.person;
    expect(at([{ ...desk, y: edge }])).toHaveLength(1);
    // Further back it stands behind them, and they in front of it: the court's raised bench behind its lawyers.
    expect(at([{ ...desk, label: 'the raised bench', y: edge - 0.002 }])).toEqual([]);
  });

  it('only over the floor’s stretch, and never one over most of it (the floor itself, or misread)', () => {
    expect(at([VAN])).toEqual([]);
    const most = SOLID_MOST * (MAIN.x1 - MAIN.x0);
    expect(at([{ label: 'the counting tables', y: 0.6, x0: 0.32, x1: 0.32 + most - 0.01 }])).toHaveLength(1);
    expect(at([{ label: 'the counting tables', y: 0.6, x0: 0.32, x1: 0.32 + most + 0.01 }])).toEqual([]);
  });

  it('none where the set says nothing of where its people stand or of its solid things', () => {
    expect(solidsAtFeet({ floorY: 0.58, surfaces: [], solids: [CRATES] })).toEqual([]);
    expect(solidsAtFeet({ floorY: 0.58, surfaces: [], stand: MAIN })).toEqual([]);
    expect(solidsAtFeet(null)).toEqual([]);
  });
});

describe('people spaced clear of the solid things at their feet (KI-709)', () => {
  // On the depot's counting floor at its own scale: people 0.15 of the frame tall.
  const onMain = (actors: StageActor[]) => stage(actors.map((a) => ({ ...a, y: MAIN.y, height: MAIN.person })));
  const floor = [MAIN.x0, MAIN.x1] as const;
  const hw = (0.15 * 0.55) / (16 / 9) / 2;

  it('a robber stood over the crates is moved out of them, and the scene says so', () => {
    const p = onMain([actor('robber', 0.33), actor('guard', 0.55)]);
    expect(spacingFaults(p, aspect, new Set(), [], undefined, undefined, [CRATES])).toEqual({ overlaps: 0, inFront: 0, inCorner: 0, inSolid: 1, atEnds: 0 });
    const r = spaceActors(p, aspect, new Set(), [], new Set(), undefined, undefined, false, floor, [CRATES]);
    const robber = r.params.actors.find((a) => a.id === 'robber')!;
    expect(shareOver(robber.x, hw, CRATES)).toBeLessThanOrEqual(0.2 + 1e-6);
    expect(spacingFaults(r.params, aspect, new Set(), [], undefined, undefined, [CRATES]).inSolid).toBe(0);
    expect(r.notes).toEqual(['people moved out of the crates on the left (KI-709)']);
    expect(RenderStageParams.safeParse(r.params).success).toBe(true);
    // Not asked to keep it clear: as before, nothing moves.
    expect(spaceActors(p, aspect, new Set(), [], new Set(), undefined, undefined, false, floor).params).toBe(p);
  });

  it('a solid thing someone already standing here at the cut stands in gave way before: it is not kept clear', () => {
    const p = onMain([actor('robber', 0.33), actor('guard', 0.55)]);
    expect(spaceActors(p, aspect, new Set(), [], new Set(['robber']), undefined, undefined, false, floor, [CRATES]).params).toBe(p);
  });

  it('it gives way where they stand, and only there: a newcomer is not stood in the rest of it (KI-815)', () => {
    // The robber stands in the crates, held at the cut; the guard, new, is staged at their right, in the crates too.
    const p = onMain([actor('robber', 0.33), actor('guard', 0.36)]);
    const r = spaceActors(p, aspect, new Set(), [], new Set(['robber']), undefined, undefined, false, floor, [CRATES]);
    const at = Object.fromEntries(r.params.actors.map((a) => [a.id, a.x]));
    expect(at.robber).toBe(0.33);
    expect(shareOver(at.robber!, hw, CRATES)).toBeGreaterThan(0.2);
    expect(at.guard).toBeGreaterThan(at.robber!);
    expect(shareOver(at.guard!, hw, CRATES)).toBeLessThanOrEqual(0.2 + 1e-6);
    expect(r.notes[0]).toMatch(/moved out of the crates on the left \(KI-709\) \(the 1 already standing here at the cut kept their spot where the room allowed\)$/);
    // Not held: both moved out of them.
    const free = spaceActors(p, aspect, new Set(), [], new Set(), undefined, undefined, false, floor, [CRATES]);
    for (const a of free.params.actors) expect(shareOver(a.x, hw, CRATES)).toBeLessThanOrEqual(0.2 + 1e-6);
  });

  it('someone already standing here at the cut reaching a little into it is not moved for it (KI-815)', () => {
    // The member of staff reaches 14% of their drawing's width into the crates: more than a person may lean into a
    // solid thing, less than standing in it. The crates kept whole moved them 0.2% of the frame, so the scene builder
    // gave the crates up whole (a held person is never moved) and a newcomer was stood in them.
    const drawn = (0.15 * 0.5) / (16 / 9) / 2;
    const p = onMain([actor('staff', 0.385), actor('robber', 0.32)]);
    const share = shareOver(0.385, drawn, CRATES);
    expect(share).toBeGreaterThan(0.1);
    expect(share).toBeLessThan(0.2);
    const r = spaceActors(p, aspect, new Set(), [], new Set(['staff']), undefined, undefined, false, floor, [CRATES]);
    const at = Object.fromEntries(r.params.actors.map((a) => [a.id, a.x]));
    expect(at.staff).toBe(0.385);
    expect(shareOver(at.robber!, hw, CRATES)).toBeLessThanOrEqual(0.2 + 1e-6);
    expect(spacingFaults(r.params, aspect, new Set(), [], undefined, undefined, [CRATES]).overlaps).toBe(0);
    expect(RenderStageParams.safeParse(r.params).success).toBe(true);
  });

  it('with no room for them all clear of it, the scene is left as it was and says what is wrong', () => {
    const p = onMain([actor('a', 0.33), actor('b', 0.38), actor('c', 0.43), actor('d', 0.48), actor('e', 0.53), actor('f', 0.6)]);
    const wide: Solid = { label: 'the counting tables', y: 0.6, x0: 0.3, x1: 0.53 };
    const r = spaceActors(p, aspect, new Set(), [], new Set(), undefined, undefined, false, floor, [wide]);
    expect(r.params).toBe(p);
    expect(r.notes[0]).toMatch(/^people not spaced again: no room for them all beside each other \(.*\d in the set's solid things\)$/);
  });

  it('a step that moves people tells which solid things it moved someone into: not one they stood in before, nor one they are still clear of', () => {
    const s: SetSurfaces = { floorY: MAIN.y, surfaces: [], stand: MAIN, solids: [CRATES] };
    const before = onMain([actor('robber', 0.45), actor('guard', 0.6)]);
    const moved = (x: number) => ({ actors: before.actors.map((a) => (a.id === 'robber' ? { ...a, x } : a)) });
    expect(movedIntoSolids(before, moved(0.33), s, aspect)).toEqual([CRATES]);
    expect(movedIntoSolids(before, moved(0.4), s, aspect)).toEqual([]);
    expect(movedIntoSolids(onMain([actor('robber', 0.34), actor('guard', 0.6)]), moved(0.33), s, aspect)).toEqual([]);
    expect(movedIntoSolids(before, moved(0.33), { ...s, solids: [] }, aspect)).toEqual([]);
    expect(movedIntoSolids(before, moved(0.33), null, aspect)).toEqual([]);
  });
});

describe("the narrator's presenter beat never stands anyone in a solid thing (KI-709)", () => {
  const PROFILE = { ...SAY_WHAT_NARRATOR, ...SAY_WHAT_NARRATOR_LIVING, modes: SAY_WHAT_NARRATOR_MODES } as unknown as ChannelNarrator;
  const corner = narratorZone(PROFILE, 16 / 9).reserved;
  const person = (id: string, x: number) => actor(id, x, { poses: [{ atMs: 0, sprite: 'cast/townsperson-mock.png' }], y: 0.95, height: 0.58 });
  const set = (solids: Solid[]): SetSurfaces => ({ floorY: 0.95, surfaces: [], stand: { y: 0.95, x0: 0.02, x1: 0.98, person: 0.58 }, solids });
  const room = (p: RenderStageParams, surfaces?: SetSurfaces) => presenterRoom(p, 8000, 2000, 6000, corner, { fps: 30, ...(surfaces ? { surfaces } : {}) });
  const xs = (p: RenderStageParams | undefined) => Object.fromEntries((p?.actors ?? []).map((a) => [a.id, a.x]));
  /** A standing figure's half width, 0.58 of the frame tall (a drawing of unknown shape). */
  const hw = actorHalfWidth({ height: 0.58, poses: [] });
  const desk: Solid = { label: "the reporter's desk", y: 0.97, x0: 0.4, x1: 0.52 };

  it('where moving them right of him as usual would stand someone in a desk, they are spaced right of him clear of it', () => {
    const p = stage([person('reporter', 0.3), person('editor', 0.62)]);
    expect(room(p)).toMatchObject({ how: 'staging', notes: ["1 actor(s) moved right of the narrator's presenter beat"] });
    expect(xs(room(p)?.params)).toEqual({ reporter: 0.45, editor: 0.62 });
    const r = room(p, set([desk]))!;
    expect(r.how).toBe('staging');
    expect(r.notes).toEqual(['people kept clear of the narrator’s presenter beat', "kept clear of the reporter's desk: moved right of him as usual, someone would have stood in it (KI-709)"]);
    // Both right of his room, clear of the desk and of each other.
    expect(spacingFaults(r.params, () => undefined, new Set(), [], PRESENTER_ROOM.x1, undefined, [desk])).toEqual({ overlaps: 0, inFront: 0, inCorner: 0, inSolid: 0, atEnds: 0 });
    for (const a of r.params.actors) expect(shareOver(a.x, hw, desk)).toBeLessThanOrEqual(0.2 + 1e-6);
    expect(xs(r.params).reporter).toBeGreaterThan(desk.x1);
    expect(RenderStageParams.safeParse(r.params).success).toBe(true);
    // A desk elsewhere changes nothing.
    expect(xs(room(p, set([{ ...desk, x0: 0.8, x1: 0.95 }]))?.params)).toEqual({ reporter: 0.45, editor: 0.62 });
    // Someone already standing in it is not moved into it: staged as usual.
    const near = stage([person('reporter', 0.42), person('editor', 0.7)]);
    expect(room(near, set([{ ...desk, x0: 0.47, x1: 0.6 }]))).toMatchObject({ how: 'staging', notes: ["1 actor(s) moved right of the narrator's presenter beat"] });
  });

  it('with no room right of him for them all clear of it, the camera, and it says why; else no room here', () => {
    const three = stage([person('reporter', 0.42), person('editor', 0.62), person('clerk', 0.78)]);
    const r = room(three, set([{ ...desk, x0: 0.5, x1: 0.56 }]))!;
    expect(r.how).toBe('camera');
    expect(xs(r.params)).toEqual({ reporter: 0.42, editor: 0.62, clerk: 0.78 });
    // People standing at the picture's foot: the camera looks down as it eases in, and holds them whole (KI-801).
    expect(r.notes[0]).toMatch(/^the camera eases to zoom 1\.\d\d for the narrator's presenter beat \(staging right of him would stand someone in the reporter's desk, with no room for them all clear of it \(KI-709\)\), looking down so that no one on stage is cut off \(KI-801\)$/);
    for (let ms = 0; ms < 8000; ms += 100) expect(holdsEveryoneAt(r.params, ms)).toBe(true);
    // The clerk further right: the zoom that clears his room would cut them off at the frame's right, so no room here.
    expect(room(stage([person('reporter', 0.42), person('editor', 0.62), person('clerk', 0.84)]), set([{ ...desk, x0: 0.5, x1: 0.56 }]))).toBeNull();
    expect(room(stage([person('reporter', 0.3), person('editor', 0.5), person('clerk', 0.62)]), set([{ ...desk, x0: 0.4, x1: 0.75 }]))).toBeNull();
  });

  it('one someone already stands in gave way when the scene was built: it stays so, and keeps no one out', () => {
    const cabinets: Solid = { label: 'the filing cabinets', y: 0.97, x0: 0.7, x1: 0.8 };
    const p = stage([person('reporter', 0.3), person('clerk', 0.75)]);
    expect(solidsStoodIn(p, set([desk, cabinets]), () => undefined)).toEqual([cabinets]);
    expect(solidsStoodIn(p, set([desk]), () => undefined)).toEqual([]);
    expect(solidsStoodIn(p, null, () => undefined)).toEqual([]);
    const r = room(p, set([desk, cabinets]))!;
    expect(r.how).toBe('staging');
    expect(r.notes[1]).toBe("kept clear of the reporter's desk: moved right of him as usual, someone would have stood in it (KI-709)");
    const at = xs(r.params);
    expect(shareOver(at.reporter!, hw, desk)).toBeLessThanOrEqual(0.2 + 1e-6);
    // The clerk stands in the cabinets still, a step aside for the reporter: never pushed out of them across the room.
    expect(shareOver(at.clerk!, hw, cabinets)).toBeGreaterThan(0.2);
    expect(Math.abs(at.clerk! - 0.75)).toBeLessThan(0.05);
  });
});

describe("the narrator's presenter beat never stands anyone in front of a painted vehicle, nor leaves a thing barely in the frame (KI-750)", () => {
  const PROFILE = { ...SAY_WHAT_NARRATOR, ...SAY_WHAT_NARRATOR_LIVING, modes: SAY_WHAT_NARRATOR_MODES } as unknown as ChannelNarrator;
  const corner = narratorZone(PROFILE, 16 / 9).reserved;
  const person = (id: string, x: number) => actor(id, x, { poses: [{ atMs: 0, sprite: 'cast/townsperson-mock.png' }], y: 0.95, height: 0.58 });
  /** A set whose reading names a vehicle painted in it (keepClear: its body across). */
  const painted = (keepClear: PaintedSpan[]): SetSurfaces => ({ floorY: 0.95, surfaces: [], stand: { y: 0.95, x0: 0.02, x1: 0.98, person: 0.58 }, solids: [], keepClear: keepClear.map((k) => ({ label: 'the helicopter', ...k })) });
  const room = (p: RenderStageParams, o: { surfaces?: SetSurfaces; room?: 'staging' | 'camera'; things?: EdgeThing[] } = {}) => presenterRoom(p, 8000, 2000, 6000, corner, { fps: 30, ...o });
  const xs = (p: RenderStageParams | undefined) => Object.fromEntries((p?.actors ?? []).map((a) => [a.id, a.x]));
  const noShape = () => undefined;
  const heli: PaintedSpan = { x0: 0.4, x1: 0.52 };
  /** The same people seen through a camera of its own. */
  const at = (p: RenderStageParams, zoom: number) => RenderStageParams.parse({ ...p, camera: { keys: [{ atMs: 0, zoom, x: 0, y: 0, ease: 'smooth' }] } });

  it('a step that moves people tells who it moved in front of the middle of a painted vehicle: not one who stood there before, nor one still clear of it', () => {
    const before = stage([person('reporter', 0.3), person('editor', 0.46)]);
    const moved = (x: number) => ({ ...before, actors: before.actors.map((a) => (a.id === 'reporter' ? { ...a, x } : a)) });
    // The editor stood in front of it already (the build kept them so: no room clear of it); the reporter is moved there.
    expect(movedInFront(before, moved(0.45), noShape, new Set(), [heli])).toEqual(['reporter']);
    expect(movedInFront(before, moved(0.2), noShape, new Set(), [heli])).toEqual([]);
    expect(movedInFront(before, moved(0.45), noShape, new Set(), [])).toEqual([]);
    expect(movedInFront(before, moved(0.45), noShape, new Set(), [{ x0: 0.8, x1: 0.95 }])).toEqual([]);
  });

  it('where moving them right of him as usual would stand someone in front of it, they are spaced right of him off its middle', () => {
    const p = stage([person('reporter', 0.3), person('editor', 0.62)]);
    // Without the reading, the reporter is moved right of his room into the helicopter's middle.
    const usual = room(p)!;
    expect(usual).toMatchObject({ how: 'staging', notes: ["1 actor(s) moved right of the narrator's presenter beat"] });
    expect(xs(usual.params)).toEqual({ reporter: 0.45, editor: 0.62 });
    expect(movedInFront(p, usual.params, noShape, new Set(), [heli])).toEqual(['reporter']);
    const r = room(p, { surfaces: painted([heli]) })!;
    expect(r.how).toBe('staging');
    expect(r.notes).toEqual(['people kept clear of the narrator’s presenter beat', 'kept off the middle of a vehicle painted in the set or of a large object: moved right of him as usual, someone would have stood in front of it (KI-750)']);
    // Both right of his room, off its middle and clear of each other.
    expect(spacingFaults(r.params, noShape, new Set(), [heli], PRESENTER_ROOM.x1)).toEqual({ overlaps: 0, inFront: 0, inCorner: 0, inSolid: 0, atEnds: 0 });
    expect(movedInFront(p, r.params, noShape, new Set(), [heli])).toEqual([]);
    expect(xs(r.params).reporter).toBeGreaterThan(heli.x1);
    expect(RenderStageParams.safeParse(r.params).success).toBe(true);
    // A vehicle elsewhere changes nothing.
    expect(xs(room(p, { surfaces: painted([{ x0: 0.8, x1: 0.95 }]) })?.params)).toEqual({ reporter: 0.45, editor: 0.62 });
  });

  it('with no room right of him for them all off it, the camera, and it says why; else no room here', () => {
    const wide: PaintedSpan = { x0: 0.46, x1: 0.6 };
    const three = stage([person('p0', 0.44), person('p1', 0.64), person('p2', 0.84)]);
    expect(movedInFront(three, room(three)!.params, noShape, new Set(), [wide])).toEqual(['p0']);
    const r = room(three, { surfaces: painted([wide]) })!;
    expect(r.how).toBe('camera');
    expect(xs(r.params)).toEqual({ p0: 0.44, p1: 0.64, p2: 0.84 });
    expect(r.notes[0]).toMatch(/^the camera eases to zoom 1\.\d\d for the narrator's presenter beat \(staging right of him would stand someone in front of the middle of a vehicle painted in the set or of a large object, with no room for them all clear of it \(KI-750\)\)$/);
    // A little further left, the camera cannot clear his room of the first: no room here.
    const left = stage([person('p0', 0.4), person('p1', 0.62), person('p2', 0.84)]);
    expect(movedInFront(left, room(left)!.params, noShape, new Set(), [wide])).toEqual(['p0']);
    expect(room(left, { surfaces: painted([wide]) })).toBeNull();
  });

  it("the camera's ease never leaves a thing of the set barely in the frame: it looks a little closer, the thing out", () => {
    const p = stage([person('a', 0.44), person('b', 0.7)]);
    const cart: EdgeThing = { label: 'the tool cart', x0: 0.955, x1: 1, y0: 0.6, y1: 0.9 };
    // Zoom 1.04 looking left: the frame's right edge at 0.962 of the set, the cart 15% in for the beat.
    const plain = room(p, { room: 'camera' })!;
    expect(plain.notes).toEqual(["the camera eases to zoom 1.04 for the narrator's presenter beat (no staging fits right of him)"]);
    expect(newSlivers(p, plain.params, 8000, [cart]).map((x) => x.label)).toEqual(['the tool cart']);
    const r = room(p, { room: 'camera', things: [cart] })!;
    expect(r.notes).toEqual(["the camera eases to zoom 1.06 for the narrator's presenter beat (no staging fits right of him)"]);
    expect(newSlivers(p, r.params, 8000, [cart])).toEqual([]);
    expect(xs(r.params)).toEqual({ a: 0.44, b: 0.7 });
  });

  it('a staging that eases the camera and leaves a thing barely in is not used: the camera, and it says why; else no room here', () => {
    // Zoom 1.06: the staging moves the first right of his room and eases the camera 1% left, the frame's right edge to
    // 0.962 of the set, the cart (0.956–0.999) 13% in for the whole shot; 37% in as the shot was.
    const p = at(stage([person('a', 0.44), person('b', 0.66)]), 1.06);
    const cart: EdgeThing = { label: 'the tool cart', x0: 0.956, x1: 0.999, y0: 0.6, y1: 0.9 };
    const staged = room(p)!;
    expect(staged.how).toBe('staging');
    expect(staged.notes).toContain("1 camera key(s) eased so nothing comes back into the narrator's presenter beat");
    expect(newSlivers(p, staged.params, 8000, [cart]).map((x) => x.label)).toEqual(['the tool cart']);
    const r = room(p, { things: [cart] })!;
    expect(r.how).toBe('camera');
    expect(r.notes[0]).toMatch(/^the camera eases to zoom 1\.\d\d for the narrator's presenter beat \(staging right of him would leave the tool cart \(1\d% in\) barely in the frame \(KI-750\)\)$/);
    expect(newSlivers(p, r.params, 8000, [cart])).toEqual([]);
    expect(xs(r.params)).toEqual({ a: 0.44, b: 0.66 });
    // A shot closer in than the camera may ease (PRESENTER_CAMERA.maxZoom): no room here.
    const close = at(stage([person('a', 0.4), person('b', 0.62)]), 1.5);
    const crate: EdgeThing = { label: 'the crate', x0: 0.78, x1: 0.83, y0: 0.6, y1: 0.9 };
    expect(newSlivers(close, room(close)!.params, 8000, [crate]).map((x) => x.label)).toEqual(['the crate']);
    expect(room(close, { things: [crate] })).toBeNull();
  });

  it('a thing barely in as the shot was, that the staging takes out of the frame, is no reason to refuse it', () => {
    const p = at(stage([person('a', 0.44), person('b', 0.66)]), 1.06);
    // The cart 6% in as the shot was (the frame's right edge at 0.972 of the set); the staging's ease takes it out.
    const cart: EdgeThing = { label: 'the tool cart', x0: 0.97, x1: 1, y0: 0.6, y1: 0.9 };
    expect(room(p, { things: [cart] })).toEqual(room(p));
  });
});

describe('a built scene keeps its people clear of the solid things at their feet (KI-709)', () => {
  const MS = 4000;
  const STAND: Stand = { y: 0.85, x0: 0.1, x1: 0.9, person: 0.3, label: 'the office floor' };
  const reading = (solids: Solid[]): SetSurfaces => ({ floorY: STAND.y, surfaces: [], keepClear: [], stand: STAND, floors: [], solids });
  const planned = (id: string, i: number, actors: StageActor[]): PlannedScene => {
    const params = stage(actors);
    return { id, shotKey: id, startMs: i * MS, endMs: (i + 1) * MS, template: 'stage', params, source: 'choreography', notes: [], needs: [], fallback: { params, needs: [] }, fallbackReasons: [] };
  };
  const build = (shots: StageActor[][], solids: Solid[]) =>
    buildScenes({
      planned: shots.map((a, i) => planned(`SH00${i + 1}`, i, a)),
      has: () => true,
      anchorPath: null,
      ambient: new Map(),
      surfaces: new Map([[OFFICE, reading(solids)]]),
      maxHold: 60_000,
      motion: 'calm',
      grounded: true,
      spriteAspect: aspect,
      places: { rooms: new Map(), vehicles: new Map() },
    });
  const xs = (b: ReturnType<typeof build>, i: number) => new Map((b.final[i]!.params as RenderStageParams).actors.map((a) => [a.id, a.x]));
  const hw = (0.3 * 0.55) / (16 / 9) / 2;
  const DESK: Solid = { label: 'the desk', y: 0.88, x0: 0.42, x1: 0.6 };

  it('a clerk staged in the desk stands beside it; read without it, where the staging put them', () => {
    const built = build([[actor('clerk', 0.5)]], [DESK]);
    expect(shareOver(xs(built, 0).get('clerk')!, hw, DESK)).toBeLessThanOrEqual(0.2 + 1e-6);
    expect(built.reports[0]!.notes).toContain('people moved out of the desk (KI-709)');
    expect(xs(build([[actor('clerk', 0.5)]], []), 0).get('clerk')).toBe(0.5);
  });

  it('with no room for them all clear of every one, the one standing furthest back gives way first, and the scene says so', () => {
    const desk: Solid = { label: 'the desk on the left', y: 0.9, x0: 0.12, x1: 0.45 };
    const shelves: Solid = { label: 'the shelves on the right', y: 0.86, x0: 0.55, x1: 0.88 };
    const built = build([[actor('a', 0.3), actor('b', 0.5), actor('c', 0.7)]], [shelves, desk]);
    for (const x of xs(built, 0).values()) expect(shareOver(x, hw, desk)).toBeLessThanOrEqual(0.2 + 1e-6);
    expect(built.reports[0]!.notes).toContain('people moved out of the desk on the left (KI-709)');
    expect(built.reports[0]!.notes).toContain('no room for them all clear of the shelves on the right: not kept clear in this shot (KI-709)');
  });

  it('never moves someone already standing here at the cut: the solid thing that would gives way instead', () => {
    const cabinets: Solid = { label: 'the filing cabinets', y: 0.86, x0: 0.1, x1: 0.4 };
    const desk: Solid = { label: 'the long desk', y: 0.9, x0: 0.59, x1: 0.9 };
    // Both new to the place: both kept clear of both, between them.
    const fresh = build([[actor('guard', 0.495), actor('clerk', 0.7)]], [cabinets, desk]);
    for (const x of xs(fresh, 0).values()) for (const k of [cabinets, desk]) expect(shareOver(x, hw, k)).toBeLessThanOrEqual(0.2 + 1e-6);
    // The guard already here at the cut: he keeps his spot, the clerk leaves the desk, and the cabinets give way.
    const built = build([[actor('guard', 0.495)], [actor('guard', 0.495), actor('clerk', 0.7)]], [cabinets, desk]);
    expect(xs(built, 1).get('guard')).toBe(xs(built, 0).get('guard'));
    expect(shareOver(xs(built, 1).get('clerk')!, hw, desk)).toBeLessThanOrEqual(0.2 + 1e-6);
    expect(built.reports[1]!.notes).toContain('no room for them all clear of the filing cabinets without moving whoever is already standing here at the cut: not kept clear in this shot (KI-709)');
  });

  it('one that gave way for want of room keeps a newcomer out of it at the next cut, where the person in it stands still (KI-815)', () => {
    // Five along the office and a long desk: no room for them all clear of it, so it gives way, and some stand in it.
    const long: Solid = { label: 'the long desk', y: 0.88, x0: 0.3, x1: 0.7 };
    const crowd = ['a', 'b', 'c', 'd', 'e'].map((id, i) => actor(id, 0.15 + i * 0.115));
    const first = build([crowd], [long]);
    expect(first.reports[0]!.notes).toContain('no room for them all clear of the long desk: not kept clear in this shot (KI-709)');
    const [inIt, x] = [...xs(first, 0)].find(([, v]) => shareOver(v, hw, long) > 0.2)!;
    // At the next cut only one of them is still here, and a newcomer is staged in the rest of the desk beside them.
    const side = x < (long.x0 + long.x1) / 2 ? 1 : -1;
    const fresh = actor('newcomer', x + side * 0.1, { enter: { atMs: 1000, from: 'none' } });
    expect(shareOver(fresh.x, hw, long)).toBeGreaterThan(0.2);
    const built = build([crowd, [actor(inIt, crowd.find((a) => a.id === inIt)!.x), fresh]], [long]);
    expect(xs(built, 0)).toEqual(xs(first, 0));
    const now = xs(built, 1);
    // They stand where they stood, in the desk; the newcomer stands clear of it, not in the rest of it.
    expect(now.get(inIt)).toBe(x);
    expect(shareOver(now.get('newcomer')!, hw, long)).toBeLessThanOrEqual(0.2 + 1e-6);
    expect(built.reports[1]!.notes.some((n) => /not kept clear in this shot/.test(n))).toBe(false);
    expect(built.reports[1]!.notes.some((n) => /moved out of the long desk \(KI-709\)/.test(n))).toBe(true);
  });

  it("whoever is left standing in one is who the render's report counts, by the same measure; no one else (KI-816)", () => {
    const desk: Solid = { label: 'the desk on the left', y: 0.9, x0: 0.12, x1: 0.45 };
    const shelves: Solid = { label: 'the shelves on the right', y: 0.86, x0: 0.55, x1: 0.88 };
    const built = build([[actor('a', 0.3), actor('b', 0.5), actor('c', 0.7)]], [shelves, desk]);
    const found = inSolids(built.final, new Map([[OFFICE, reading([shelves, desk])]]), aspect)!;
    // The shelves gave way for want of room: whoever stands in them is counted, each drawing measured as it is drawn.
    const final = built.final[0]!.params as RenderStageParams;
    const drawn = (a: StageActor) => (a.height * 0.5) / (16 / 9) / 2;
    const inShelves = final.actors.filter((a) => shareOver(a.x, drawn(a), shelves) > 0.2).map((a) => a.id);
    expect(inShelves.length).toBeGreaterThan(0);
    expect(final.actors.filter((a) => shareOver(a.x, drawn(a), desk) > 0.2)).toEqual([]);
    expect(found.map((f) => f.who).sort()).toEqual(inShelves.sort());
    for (const f of found) expect(f).toMatchObject({ scene: 'SH001', solid: 'the shelves on the right' });
    // A clerk staged in a desk was moved out of it: there is no one to count.
    expect(inSolids(build([[actor('clerk', 0.5)]], [DESK]).final, new Map([[OFFICE, reading([DESK])]]), aspect)).toEqual([]);
  });
});

describe("who is left standing in a solid thing at their feet, counted on the render's report (KI-816)", () => {
  const DEPOT = 'cast/sets/depot.png';
  /** People on one of the depot's floors (the counting room where none is named), at its own scale. */
  const on = (actors: StageActor[], floor: Stand = MAIN): RenderStageParams => {
    const p = stage(actors.map((a) => ({ ...a, y: floor.y, height: floor.person })), DEPOT);
    return floor === MAIN ? p : { ...p, set: { ...p.set, floor: floor.label! } };
  };
  const drawn = (floor: Stand) => (floor.person * 0.5) / (16 / 9) / 2;
  const main = onFloor(depot, null)!;
  const scene = (id: string, params: unknown, template = 'stage') => ({ id, template, params });

  it("by the spacing's own measure: more than a fifth of their width over it, with the one they stand furthest into", () => {
    // The robber stands in the crates; the guard is clear of them; the member of staff reaches 14% of their width in.
    expect(shareOver(0.385, drawn(MAIN), CRATES)).toBeGreaterThan(0.1);
    expect(shareOver(0.385, drawn(MAIN), CRATES)).toBeLessThan(0.2);
    const p = on([actor('robber', 0.33), actor('guard', 0.55), actor('staff', 0.385)]);
    expect(peopleInSolids(p, main, aspect)).toEqual([{ id: 'robber', solid: CRATES, share: 1 }]);
    // Between two solid things, in both: the one they stand furthest into.
    const left: Solid = { label: 'the crates on the left', y: 0.6, x0: 0.3, x1: 0.34 };
    const right: Solid = { label: 'the cash table', y: 0.6, x0: 0.34, x1: 0.45 };
    const both = peopleInSolids(on([actor('robber', 0.35)]), { ...main, solids: [left, right] }, aspect);
    expect(both.map((x) => x.solid)).toEqual([right]);
    expect(both[0]!.share).toBeCloseTo(shareOver(0.35, drawn(MAIN), right), 6);
    expect(shareOver(0.35, drawn(MAIN), left)).toBeGreaterThan(0.2);
  });

  it('never a piece cut from the set (drawn over whoever stands behind it), nor where the set says nothing of them or of where its people stand', () => {
    const p = on([actor('robber', 0.33)]);
    const piece = { solid: CRATES, floor: null, box: { x0: 0.3, y0: 0.5, x1: 0.37, y1: 0.6 }, sprite: 'pieces/crates.png' };
    expect(peopleInSolids(p, { ...main, pieces: [piece] }, aspect)).toEqual([]);
    expect(peopleInSolids(p, { ...main, solids: [] }, aspect)).toEqual([]);
    expect(peopleInSolids(p, { ...main, stand: null }, aspect)).toEqual([]);
    expect(peopleInSolids(p, null, aspect)).toEqual([]);
  });

  it("each scene on the floor it stands its people on: the counting room's crates, the basement's safe", () => {
    // The basement's safe stands at its people's feet; the stairs down come no further forward than its back wall.
    const SAFE: Solid = { label: 'the safe', y: 0.94, x0: 0.6, x1: 0.7 };
    const read = { ...depot, solids: [...depot.solids!, SAFE] };
    expect(solidsAtFeet(onFloor(read, VAULT.label))).toEqual([SAFE]);
    // Each named by the character they play, with their share of width rounded: a member of staff most of the way in.
    const playing = (id: string, who: string, x: number): StageActor => ({ ...actor(id, x), poses: [{ atMs: 0, sprite: `cast/characters/${who}/base.png` }] });
    const share = shareOver(0.365, drawn(MAIN), CRATES);
    expect(share).toBeGreaterThan(0.5);
    expect(share).toBeLessThan(0.9);
    const scenes = [
      scene('SH001', on([actor('robber', 0.33), actor('guard', 0.55)])),
      scene('SH002', {}, 'map'),
      // The basement: the clerk in the safe; the robber below the crates, which stand on the floor above.
      scene('SH003', on([playing('a2', 'clerk', 0.65), actor('robber', 0.33)], VAULT)),
      scene('SH004', on([playing('a3', 'staff', 0.365)])),
    ];
    const found = inSolids(scenes, new Map([[DEPOT, read]]), aspect);
    const pct = Math.round(share * 100);
    expect(found).toEqual<InSolid[]>([
      { scene: 'SH001', who: 'robber', solid: 'the crates on the left', share: 1, detail: 'SH001: robber stands in the crates on the left (100% of their width over it)' },
      { scene: 'SH003', who: 'clerk', solid: 'the safe', share: 1, detail: 'SH003: clerk stands in the safe (100% of their width over it)' },
      { scene: 'SH004', who: 'staff', solid: 'the crates on the left', share: pct / 100, detail: `SH004: staff stands in the crates on the left (${pct}% of their width over it)` },
    ]);
  });

  it("nothing to count where no scene's set was read for its solid things on a floor its people stand on", () => {
    const scenes = [scene('SH001', on([actor('robber', 0.33)]))];
    const { solids: _solids, ...unread } = depot;
    expect(inSolids(scenes, new Map([[DEPOT, unread]]), aspect)).toBeNull();
    expect(inSolids(scenes, new Map([[DEPOT, { ...depot, stand: null, floors: [] }]]), aspect)).toBeNull();
    expect(inSolids(scenes, new Map(), aspect)).toBeNull();
    expect(inSolids([scene('SH001', {}, 'map')], new Map([[DEPOT, depot]]), aspect)).toBeNull();
    // Read, and none found: no one stands in one.
    expect(inSolids(scenes, new Map([[DEPOT, { ...depot, solids: [] }]]), aspect)).toEqual([]);
  });

  it("the 'solids' check: information only, never failing the render; it counts them and the shots, and names the first five", () => {
    expect(INFORMATION_CHECKS).toContain('solids');
    expect(solidsCheck([])).toEqual({ name: 'solids', ok: true, detail: 'no one stands in a solid thing at their feet (crates, shelving, stairs, a desk, a dock) in any shot' });
    const hit = (scene: string, who: string): InSolid => ({ scene, who, solid: 'the desk', share: 0.5, detail: `${scene}: ${who} stands in the desk (50% of their width over it)` });
    expect(solidsCheck([hit('SH018', 'clerk'), hit('SH018', 'officer'), hit('SH044', 'clerk')])).toEqual({
      name: 'solids',
      ok: false,
      detail: '3 person(s) left standing in a solid thing at their feet, in 2 shot(s): SH018: clerk stands in the desk (50% of their width over it); SH018: officer stands in the desk (50% of their width over it); SH044: clerk stands in the desk (50% of their width over it)',
    });
    const many = solidsCheck(['a', 'b', 'c', 'd', 'e', 'f'].map((who, i) => hit(`SH00${i + 1}`, who)));
    expect(many.detail).toMatch(/^6 person\(s\) left standing in a solid thing at their feet, in 6 shot\(s\): SH001: a .*; SH005: e stands in the desk \(50% of their width over it\); …$/);
    expect(many.detail).not.toContain('SH006');
  });
});
