import { narratorZone, RenderStageParams, type StageActor, type StageCameraKey, type StageProp, type StagePropKey } from '@docengine/core';
import { describe, expect, it } from 'vitest';
import { buildScenes } from './build.ts';
import { CROP_MIN, continuityFlags } from './continuity.ts';
import { markHeld, thingName, thingsAbout } from './framed.ts';
import { heldBox, heldShortAt, heldThings, heldWorseAt, keepActorsInFrame, thingCutAt } from './motion.ts';
import { clearNarratorZone } from './narrator.ts';
import type { PlannedScene } from './plan.ts';
import { FRAME_ASPECT } from './rules.ts';
import type { StageWord } from './types.ts';

/**
 * FRAME-1 (KI-837). Story 1 in full as the system staged it (SYS-7): the reviewers found the helicopter cut off at the
 * frame's edge in the shots about it. In the plan's staging the abandoned Bell 206 stood whole in the set, but the
 * camera pushed in on the people and held only them: 17.0% of the frame's width of the helicopter past its right edge
 * in "the helicopter turns up. Abandoned" (SH082), 9.0% in "police even moved their helicopters to safety" (SH018);
 * held by the scene builder alone, the narrator corner's clearing cut it again. The camera now holds whole each large
 * thing standing still on stage that the shot's words name, as it holds the people, and nothing later cuts it
 * further; the check counts any left cut (CROP, by the thing's name).
 */

const HANGAR = 'cast/sets/set-the-hangar.png';
const HELI = 'cast/props/abandoned-bell-206.png';
const CAR = 'cast/props/getaway-car.png';
const sprite = (who: string) => `cast/characters/${who}/base.png`;
const actor = (id: string, who: string, x: number, o: Partial<StageActor> = {}): StageActor => ({
  id,
  poses: [{ atMs: 0, sprite: sprite(who) }],
  x,
  y: 0.95,
  height: 0.5,
  enter: { atMs: 0, from: 'none' },
  hops: [],
  talk: [],
  zIndex: 10,
  ...o,
});
const keyOf = (atMs: number, x: number, y: number, o: Partial<StagePropKey> = {}): StagePropKey => ({ atMs, x, y, ...o });
const prop = (id: string, file: string, x: number, o: Partial<StageProp> = {}): StageProp => ({ id, sprite: file, height: 0.4, keys: [keyOf(0, x, 0.75)], arc: 0, zIndex: 5, placement: 'rests', ...o });
const cam = (atMs: number, zoom = 1, x = 0, y = 0): StageCameraKey => ({ atMs, zoom, x, y, ease: 'smooth' });
const scene = (actors: StageActor[], props: StageProp[], keys: StageCameraKey[] = [cam(0)]) =>
  RenderStageParams.parse({ set: { background: HANGAR, colour: '#ffffff' }, actors, props, pops: [], shapes: [], camera: { keys }, effects: [] });
const MS = 4000;
const FRAMES = Array.from({ length: 120 }, (_, f) => (f * 1000) / 30);
/** The pictures' shapes: a helicopter twice as wide as tall, a car a little wider, the people half as wide. */
const aspect = (path: string) => (path === HELI ? 2 : path === CAR ? 2.4 : 0.5);
const worstCut = (p: RenderStageParams, file: string) => {
  const box = heldBox(p.props.find((q) => q.sprite === file)!, aspect)!;
  return Math.max(0, ...FRAMES.map((ms) => thingCutAt(p, box, ms)?.by ?? 0));
};
/** Story 1's SH082 as staged: two officers at the left, the abandoned helicopter at the right, the camera pushing in on them. */
const sh082 = () => scene([actor('a1', 'officer-1', 0.3), actor('a2', 'officer-2', 0.45)], [prop('p1', HELI, 0.72)], [cam(0, 1.15, -0.05, 0.05), cam(MS, 1.7, -0.12, 0.12)]);
/** A shot framed with the things it is about held whole (as the scene builder marks them). */
const framedOn = (p: RenderStageParams, about?: ReadonlySet<string>) => keepActorsInFrame(markHeld(p, about, aspect), aspect).params;

describe('what the shot is about (FRAME-1, KI-837)', () => {
  const kinds = new Map([
    [HELI, 'helicopter'],
    [CAR, 'car'],
  ]);
  const heard = (startMs: number, text: string): StageWord[] => text.split(' ').map((w, i) => ({ id: `w${startMs}-${i}`, text: w, startMs: startMs + i * 100, endMs: startMs + i * 100 + 80 }) as StageWord);
  const scenes = [
    { id: 'SH081', startMs: 0, endMs: 4000 },
    { id: 'SH082', startMs: 4000, endMs: 8000 },
    { id: 'SH083', startMs: 8000, endMs: 12000 },
    { id: 'SH084', startMs: 12000, endMs: 16000 },
  ];

  it("each scene's large things are the drawings of the kinds its words name, whatever words name them", () => {
    const words = [...heard(0, 'Police arrive at the depot'), ...heard(4000, 'The helicopter turns up. Abandoned'), ...heard(8000, 'They took the getaway car and a helicopter'), ...heard(12000, 'Police even moved their helicopters to safety')];
    const about = thingsAbout(scenes, words, kinds);
    expect([...about.keys()]).toEqual(['SH082', 'SH083', 'SH084']);
    expect([...about.get('SH082')!]).toEqual([HELI]);
    expect(new Set(about.get('SH083'))).toEqual(new Set([HELI, CAR]));
    expect([...about.get('SH084')!]).toEqual([HELI]);
  });

  it('a thing of the place named after a kind is not the kind ("a helicopter pad"); no large props, no words: nothing', () => {
    expect(thingsAbout(scenes, heard(0, 'They landed on the helicopter pad'), kinds).size).toBe(0);
    expect(thingsAbout(scenes, heard(0, 'The helicopter turns up'), new Map()).size).toBe(0);
    expect(thingsAbout(scenes, [], kinds).size).toBe(0);
    // A word is the scene's where its middle lies in it (as the plan reads words over a shot).
    expect([...thingsAbout(scenes, [{ id: 'w', text: 'helicopter', startMs: 3950, endMs: 4100 } as StageWord], kinds).keys()]).toEqual(['SH082']);
  });

  it("a drawing's plain name, from its file", () => {
    expect(thingName(HELI)).toBe('abandoned bell 206');
    expect(thingName('cast/props/a.png')).toBe('a');
  });
});

describe('the camera holds the thing the shot is about whole (FRAME-1, KI-837)', () => {
  it('a large thing standing still on stage is held in its box: at its largest size, by its picture’s shape, inside the set', () => {
    const p = prop('p1', HELI, 0.72, { keys: [keyOf(0, 0.72, 0.75), keyOf(2000, 0.72, 0.75, { scale: 1.1 })] });
    const box = heldBox(p, aspect)!;
    const h = 0.4 * 1.1;
    const w = (h * 2) / FRAME_ASPECT;
    expect(box.l).toBeCloseTo(0.72 - w / 2, 9);
    expect(box.r).toBeCloseTo(0.72 + w / 2, 9);
    expect(box.t).toBeCloseTo(0.75 - h / 2, 9);
    expect(box.b).toBeCloseTo(0.75 + h / 2, 9);
    // A part past the set's edge is never on screen: only what lies inside it is held.
    expect(heldBox(prop('p1', HELI, 0.95), aspect)!.r).toBe(1);
    // Unknown picture shape: as wide as tall.
    expect(heldBox(prop('p1', 'cast/props/x.png', 0.5))!.r - heldBox(prop('p1', 'cast/props/x.png', 0.5))!.l).toBeCloseTo(0.4 / FRAME_ASPECT, 9);
  });

  it('what flies, drives, rides on a shape or is a piece of the set is not held: it keeps its own path', () => {
    expect(heldBox(prop('p1', HELI, 0.5, { placement: 'flies' }), aspect)).toBeNull();
    expect(heldBox(prop('p1', HELI, 0.5, { keys: [keyOf(0, 0.2, 0.75), keyOf(2000, 0.9, 0.75)], placement: 'moves' }), aspect)).toBeNull();
    expect(heldBox(prop('p1', HELI, 0.5, { attachTo: 's1' }), aspect)).toBeNull();
    expect(heldBox(prop('p1', HELI, 0.5, { piece: true }), aspect)).toBeNull();
  });

  it("story 1's SH082: the push-in on the officers cut the helicopter; held, it is whole in every frame and so are they", () => {
    const shot = sh082();
    const people = keepActorsInFrame(shot, aspect).params;
    expect(worstCut(people, HELI)).toBeGreaterThan(0.1);
    const held = framedOn(shot, new Set([HELI]));
    expect(worstCut(held, HELI)).toBe(0);
    for (const ms of FRAMES) expect(heldShortAt(held, ms, aspect), `${ms} ms`).toBe(0);
    // Still a push-in where the thing leaves room: the camera only goes as wide as it must.
    expect(held.camera.keys.at(-1)!.zoom).toBeGreaterThan(1);
  });

  it('held on every side: a thing left of the people, and one standing taller than them, as one right of them', () => {
    // SH082 mirrored: the helicopter at the left, the camera pushing in on the officers at the right.
    const left = scene([actor('a1', 'officer-1', 0.55), actor('a2', 'officer-2', 0.7)], [prop('p1', HELI, 0.28)], [cam(0, 1.15, 0.05, 0.05), cam(MS, 1.7, 0.12, 0.12)]);
    expect(worstCut(keepActorsInFrame(left, aspect).params, HELI)).toBeGreaterThan(0.1);
    expect(worstCut(framedOn(left, new Set([HELI])), HELI)).toBe(0);
    // A thing standing above the people's heads (its top at 0.2, theirs at 0.45) while the camera looks down on them.
    const tall = scene([actor('a1', 'officer-1', 0.6), actor('a2', 'officer-2', 0.75)], [prop('p1', HELI, 0.68, { height: 0.5, keys: [keyOf(0, 0.68, 0.45)] })], [cam(0, 1.6, 0.17, 0.18), cam(MS, 1.6, 0.17, 0.18)]);
    expect(thingCutAt(keepActorsInFrame(tall, aspect).params, heldBox(tall.props[0]!, aspect)!, 0)?.side).toBe('top');
    expect(worstCut(framedOn(tall, new Set([HELI])), HELI)).toBe(0);
  });

  it('how far a thing is cut: the share of the frame past its edge as seen, at that edge', () => {
    const box = { l: 0.6, r: 1, t: 0.4, b: 0.6 };
    // At zoom 2 looking at the middle, the window is 0.25..0.75 across: 0.25 of the set past the right edge, half the frame.
    const p = scene([], [], [cam(0, 2, 0, 0)]);
    expect(thingCutAt(p, box, 0)).toEqual({ side: 'right', by: 0.5 });
    expect(thingCutAt(scene([], [], [cam(0, 2, 0.25, 0)]), box, 0)).toBeNull();
    // Looking right (the window 0.5..1), a thing at 0.2..0.4 is out at the left: 0.3 of the set, 0.6 of the frame.
    const out = thingCutAt(scene([], [], [cam(0, 2, 0.25, 0)]), { l: 0.2, r: 0.4, t: 0.4, b: 0.6 }, 0)!;
    expect(out.side).toBe('left');
    expect(out.by).toBeCloseTo(0.6, 9);
  });

  it('a thing the words do not name, or none, leaves the camera as it was for the people alone', () => {
    const shot = sh082();
    expect(framedOn(shot, new Set([CAR]))).toEqual(keepActorsInFrame(shot, aspect).params);
    expect(framedOn(shot, new Set())).toEqual(keepActorsInFrame(shot, aspect).params);
    expect(framedOn(shot)).toEqual(keepActorsInFrame(shot, aspect).params);
    // A shot of the thing alone is held on it.
    const alone = scene([], [prop('p1', HELI, 0.8)], [cam(0, 1.6, 0.18, 0.1)]);
    expect(worstCut(alone, HELI)).toBeGreaterThan(0);
    // Out to the set's edge: the camera keeps inside the set to the thousandth, under a pixel short of it.
    expect(worstCut(framedOn(alone, new Set([HELI])), HELI)).toBeLessThan(0.002);
    expect(keepActorsInFrame(alone, aspect).params).toBe(alone);
  });
});

describe('what is held, and that nothing later cuts it (FRAME-1, KI-837)', () => {
  it('marked held: a named large thing standing still; not one that flies, nor one the words do not name; a mark carried over is cleared', () => {
    const shot = scene([actor('a1', 'officer-1', 0.3)], [prop('p1', HELI, 0.72), prop('p2', CAR, 0.3, { placement: 'flies', keys: [keyOf(0, 0.3, 0.3)] })]);
    const marked = markHeld(shot, new Set([HELI, CAR]), aspect);
    expect(marked.props.map((q) => q.held)).toEqual([true, undefined]);
    expect(heldThings(marked, aspect).map((x) => x.prop.id)).toEqual(['p1']);
    // Nothing to change: the same scene back.
    expect(markHeld(marked, new Set([HELI, CAR]), aspect)).toBe(marked);
    expect(markHeld(shot, new Set([CAR]), aspect)).toBe(shot);
    expect(markHeld(shot, undefined, aspect)).toBe(shot);
    // A scene carried into the next shot (a same-place cut) keeps no mark that shot's words do not give it.
    const next = markHeld(marked, new Set([CAR]), aspect);
    expect(next.props.map((q) => q.held)).toEqual([undefined, undefined]);
    expect(markHeld(marked, undefined, aspect).props.some((q) => q.held)).toBe(false);
    // A held mark on a thing that moves holds nothing: it keeps its own path.
    const moving = { ...marked, props: [{ ...marked.props[0]!, keys: [keyOf(0, 0.2, 0.75), keyOf(2000, 0.9, 0.75)] }] };
    expect(heldThings(moving, aspect)).toEqual([]);
  });

  it('a later change of camera that cuts a held thing further is refused; one that cuts it no further, or a thing not held, is not', () => {
    // SH082 with the camera still at its push-in's end (the people whole in every frame of it).
    const still = scene([actor('a1', 'officer-1', 0.3), actor('a2', 'officer-2', 0.45)], [prop('p1', HELI, 0.72)], [cam(0, 1.7, -0.12, 0.12), cam(MS, 1.7, -0.12, 0.12)]);
    const held = framedOn(still, new Set([HELI]));
    // Framed on the people alone, the helicopter cut, then marked as the shot's thing.
    const people = keepActorsInFrame(still, aspect).params;
    const pushed = markHeld(people, new Set([HELI]), aspect);
    expect(worstCut(pushed, HELI)).toBeGreaterThan(0.1);
    expect(FRAMES.some((ms) => heldWorseAt(held, pushed, ms, aspect))).toBe(true);
    expect(FRAMES.some((ms) => heldWorseAt(held, held, ms, aspect))).toBe(false);
    // Already cut as much before: no worse.
    expect(FRAMES.some((ms) => heldWorseAt(pushed, pushed, ms, aspect))).toBe(false);
    // Not held: only the people count (they are whole in both).
    const loose = markHeld(held, undefined, aspect);
    expect(FRAMES.some((ms) => heldShortAt(people, ms, aspect) > 0)).toBe(false);
    expect(FRAMES.some((ms) => heldWorseAt(loose, people, ms, aspect))).toBe(false);
  });

  it("clearing the narrator's corner eases the camera no further in than holds the thing whole", () => {
    // Story 1's SH082: the camera held the helicopter, then was eased left so the officers came out of the narrator's
    // corner, and cut it again (14.5%). The corner's clearing reaches as far right as the held thing does.
    const corner = narratorZone(0.42).reserved;
    const shot = (held: boolean) => {
      const p = scene([actor('a1', 'officer-1', 0.33)], [prop('p1', HELI, 0.72, { height: 0.45, keys: [keyOf(0, 0.72, 0.7)] })], [cam(0, 1.3, 0.115, 0.1), cam(5000, 1.3, 0.115, 0.1)]);
      return held ? markHeld(p, new Set([HELI]), aspect) : p;
    };
    for (const held of [false, true]) expect(worstCut(shot(held), HELI)).toBe(0);
    const loose = clearNarratorZone(shot(false), 5000, corner, { fps: 30, aspect });
    expect(loose.cleared).toBe(true);
    expect(worstCut(loose.params, HELI)).toBeGreaterThan(0.1);
    const kept = clearNarratorZone(shot(true), 5000, corner, { fps: 30, aspect });
    expect(kept.cleared).toBe(true);
    expect(kept.notes.join('; ')).toMatch(/camera key\(s\) eased so nothing comes back into the narrator's corner/);
    expect(worstCut(kept.params, HELI)).toBe(0);
    for (const ms of FRAMES) expect(heldShortAt(kept.params, ms, aspect), `${ms} ms`).toBe(0);
  });
});

describe('the check counts a thing left cut off (FRAME-1, KI-837)', () => {
  const spec = (p: RenderStageParams) => [{ id: 'SH082', template: 'stage', startMs: 0, endMs: MS, params: p }];
  const about = new Map([['SH082', new Set([HELI])]]);

  it('CROP flags the thing the shot is about cut off at the frame’s edge, once, at its worst, by its name', () => {
    const cut = keepActorsInFrame(sh082(), aspect).params;
    const flags = continuityFlags(spec(cut), undefined, undefined, { aspect, about }).filter((f) => f.kind === 'CROP');
    expect(flags).toHaveLength(1);
    expect(flags[0]!.object).toBe('abandoned bell 206');
    expect(flags[0]!.who).toBeUndefined();
    expect(flags[0]!.size).toBeCloseTo(worstCut(cut, HELI), 9);
    expect(flags[0]!.detail).toMatch(/^CROP SH082 abandoned bell 206: the thing the shot is about cut off at the right of the frame, by \d+\.\d% of it at most, for \d+ ms from \d+ ms$/);
  });

  it('a cut under CROP_MIN (a sliver at the set\u2019s edge) is not counted', () => {
    const alone = scene([], [prop('p1', HELI, 0.8)], [cam(0, 1.6, 0.18, 0.1)]);
    const framed = framedOn(alone, new Set([HELI]));
    expect(worstCut(framed, HELI)).toBeGreaterThan(0);
    expect(worstCut(framed, HELI)).toBeLessThan(CROP_MIN);
    const one = [{ id: 'SH082', template: 'stage', startMs: 0, endMs: MS, params: framed }];
    expect(continuityFlags(one, undefined, undefined, { aspect, about }).filter((f) => f.kind === 'CROP')).toEqual([]);
  });

  it('held whole, nothing is flagged; a thing the words do not name is not checked', () => {
    const held = framedOn(sh082(), new Set([HELI]));
    expect(continuityFlags(spec(held), undefined, undefined, { aspect, about }).filter((f) => f.kind === 'CROP')).toEqual([]);
    const cut = keepActorsInFrame(sh082(), aspect).params;
    expect(continuityFlags(spec(cut), undefined, undefined, { aspect }).filter((f) => f.kind === 'CROP')).toEqual([]);
    expect(continuityFlags(spec(cut), undefined, undefined, { aspect, about: new Map([['SH082', new Set([CAR])]]) }).filter((f) => f.kind === 'CROP')).toEqual([]);
  });
});

describe('the scene builder holds what the shot is about (FRAME-1, KI-837)', () => {
  const planned = (id: string, i: number, p: RenderStageParams): PlannedScene => ({ id, shotKey: id, startMs: i * MS, endMs: (i + 1) * MS, template: 'stage', params: p, source: 'choreography', notes: [], needs: [], fallback: null, fallbackReasons: [] });
  const build = (about?: ReadonlyMap<string, ReadonlySet<string>>) =>
    buildScenes({ planned: [planned('SH082', 0, sh082())], has: () => true, anchorPath: null, ambient: new Map(), surfaces: new Map(), maxHold: 60_000, motion: 'cartoon', spriteAspect: aspect, places: { rooms: new Map(), vehicles: new Map() }, ...(about ? { about } : {}) });

  it('built with what each shot is about, the thing is whole all through the shot, and its row says why', () => {
    const before = build();
    const after = build(new Map([['SH082', new Set([HELI])]]));
    const p = (b: ReturnType<typeof build>) => b.final[0]!.params as RenderStageParams;
    expect(worstCut(p(before), HELI)).toBeGreaterThan(0.01);
    expect(worstCut(p(after), HELI)).toBe(0);
    for (const ms of FRAMES) expect(heldShortAt(p(after), ms, aspect), `${ms} ms`).toBe(0);
    expect(after.reports[0]!.notes).toContain('the camera holds abandoned bell 206 whole: the shot is about it (FRAME-1, KI-837)');
    expect(before.reports[0]!.notes.some((n) => n.includes('FRAME-1'))).toBe(false);
  });
});
