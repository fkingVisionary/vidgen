import { RENDER_LIMITS, RenderStageParams, stageIssues, type StageActor, type StageCameraKey, type StagePop, type StageProp } from '@docengine/core';
import { describe, expect, it } from 'vitest';
import { CAPTIONS_CLEAR, captionHits, figureAt } from './captions.ts';
import { FACES_CLEAR, facesClear, peopleRank, rankLess, underAt, underMoments } from './captions-camera.ts';
import { keepActorsInFrame } from './motion.ts';

/**
 * KI-894: render 10 of story 1 left every face of two shots (SH018, SH019) under the burned captions for the whole
 * shot: three small people in a big hangar, the camera pushed in with its centre high, so the floor line they stand on
 * came out in the band. The captions rule (KI-739) moves a prop and only reports a person. Here the camera is re-framed
 * for them by the smallest change that clears them, and only where nothing gets worse.
 */

/** Say What?'s captions band (the block of its caption look), to four decimals. */
const BAND = { x0: 0.25, x1: 0.75, y0: 0.7135, y1: 0.9253 };
const MS = 4000;
const BOX = 'cast/props/box.png';
const LADDER = 'cast/props/ladder.png';

const actor = (id: string, x: number, o: Partial<StageActor> = {}): StageActor => ({ id, poses: [{ atMs: 0, sprite: `cast/characters/${id}/base.png` }], x, y: 0.76, height: 0.13, enter: { atMs: 0, from: 'none' }, hops: [], talk: [], zIndex: 10, ...o });
const key = (atMs: number, zoom = 1, x = 0, y = 0): StageCameraKey => ({ atMs, zoom, x, y, ease: 'smooth' });
const pop = (y: number): StagePop => ({ text: '5:08', x: 0.5, y, atMs: 500, size: 90, rotation: 0, colour: '#ffffff' });
/** A thing standing on the line `feet`, `height` tall. */
const thing = (sprite: string, x: number, feet: number, height: number, o: Partial<StageProp> = {}): StageProp => ({ id: 'p1', sprite, height, keys: [{ atMs: 0, x, y: feet - height / 2, rotation: 0 }], arc: 0, zIndex: 9, placement: 'rests', ...o });
const scene = (actors: StageActor[], keys: StageCameraKey[], o: Partial<RenderStageParams> = {}): RenderStageParams =>
  RenderStageParams.parse({ set: { background: 'cast/sets/hangar.png', colour: '#ffffff' }, actors, props: [], pops: [], shapes: [], camera: { keys }, effects: [], ...o });
/** The production class: three small people on a floor line high in the picture (the hangar's reading). */
const three = (o: Partial<StageActor> = {}) => [actor('a1', 0.465, o), actor('a2', 0.5, o), actor('a3', 0.535, o)];
const withKeys = (p: RenderStageParams, keys: StageCameraKey[]): RenderStageParams => ({ ...p, camera: { keys } });
const yes = () => true;

const round3 = (v: number) => Math.round(v * 1000) / 1000;
const floor3 = (v: number) => Math.floor(v * 1000 + 1e-6) / 1000;
const roomAt = (zoom: number) => floor3(0.5 - 0.5 / zoom);
/**
 * The closed form the expectations go by. The rule calls hands under the band when 60% of the box from 0.35 to 0.65 of
 * a person is in it, which for someone inside the band's width is when the line 0.47 of the way down them is; a face,
 * the line 0.11 down. A camera key at zoom z shows the set's line L at 0.5 + z * (L - 0.5 - cam.y) of the frame, so L
 * is above the padded band when cam.y >= L - 0.5 - (band.y0 - pad - 0.5) / z.
 */
const C = CAPTIONS_CLEAR;
const handsLine = (feet: number, height: number) => feet - height + (C.hands[1] - C.handsShare * (C.hands[1] - C.hands[0])) * height;
const needY = (line: number, zoom: number) => line - 0.5 - (BAND.y0 - FACES_CLEAR.pad - 0.5) / zoom;
/** The first step of the pass's 0.002 from `from` that reaches `need`. */
const stepped = (from: number, need: number) => round3(from + Math.max(0, Math.ceil((need - from) / FACES_CLEAR.step - 1e-9)) * FACES_CLEAR.step);

function mulberry32(seed: number): () => number {
  let a = seed;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe('faces and hands above the captions, by the camera (KI-894)', () => {
  it('leaves a shot with nothing under the captions as it is: the same object, nothing tried', () => {
    const p = scene(three(), [key(0, 1)]);
    expect(captionHits(p, MS, BAND)).toEqual([]);
    const r = facesClear(p, MS, BAND, {
      ok: () => {
        throw new Error('nothing is tried where the rule passes');
      },
    });
    expect(r.params).toBe(p);
    expect(r).toMatchObject({ changed: false, how: null, tried: 0, refused: 0, notes: [], left: [] });
  });

  it('goes by the margin and the steps the change was measured with', () => {
    expect(FACES_CLEAR).toEqual({ pad: 0.01, step: 0.002, pathRounds: 30, zoomStep: 1.04, zoomSteps: 18 });
  });

  // The zoom 2 shot comes with the camera already holding the people's feet (y 0.03), as the build hands it over: a
  // shot keeping everyone in frame would still change has no limit to look down within, and is left to the zoom.
  it.each([
    [1.6, 0, 0.064],
    [1.62, 0, 0.066],
    [1.7, 0, 0.072],
    [2, 0.03, 0.09],
    [1.55, 0, 0.06],
  ])('looks down just far enough: three small people on a high floor line at zoom %d', (zoom, y0, y) => {
    const p = scene(three(), [key(0, zoom, 0, y0)]);
    expect(captionHits(p, MS, BAND)).toEqual(['a1', 'a2', 'a3'].map((id) => ({ kind: 'face', id, share: 1 })));
    const r = facesClear(p, MS, BAND, { ok: yes });
    expect(r).toMatchObject({ changed: true, how: 'tilt', left: [], tried: 1, refused: 0 });
    expect(r.params.camera.keys).toEqual([key(0, zoom, 0, y)]);
    // The closed form: (0.76 - 0.13) + 0.47 * 0.13 = 0.6911, and at zoom 1.6: 0.1911 - 0.2035 / 1.6 = 0.0639 -> 0.064.
    expect(handsLine(0.76, 0.13)).toBeCloseTo(0.6911, 10);
    expect(y).toBe(stepped(y0, needY(handsLine(0.76, 0.13), zoom)));
    expect(captionHits(r.params, MS, BAND)).toEqual([]);
    expect(underMoments(r.params, MS, BAND)).toBe(0);
    expect(r.notes).toEqual(['the camera re-framed (looking down) so no face and no hands are under the captions (the face of a1 100%, the face of a2 100%, the face of a3 100% of their time before) (KI-739, KI-894)']);
    // Only the camera's keys are new.
    expect(r.params.actors).toBe(p.actors);
    expect(r.params.props).toBe(p.props);
    expect(r.params.set).toBe(p.set);
  });

  it('moves only the key that needs it: a push-in whose opening has hands under', () => {
    const p = scene(three(), [key(0, 1.6), key(2380, 2, 0, 0.165)]);
    expect(captionHits(p, MS, BAND)).toEqual(['a1', 'a2', 'a3'].map((id) => ({ kind: 'hands', id, share: 0.28 })));
    const r = facesClear(p, MS, BAND, { ok: yes });
    expect(r).toMatchObject({ changed: true, how: 'tilt' });
    expect(r.params.camera.keys[0]).toEqual(key(0, 1.6, 0, 0.064));
    expect(r.params.camera.keys[1]).toBe(p.camera.keys[1]);
    expect(captionHits(r.params, MS, BAND)).toEqual([]);
  });

  it('goes closer, by the smallest step that clears, where looking down alone has no room', () => {
    // A low floor: people 0.25 tall with their feet at 0.92. The camera already looks as far down as zoom 1.2 lets it.
    const p = scene(three({ height: 0.25, y: 0.92 }), [key(0, 1.2, 0, roomAt(1.2))]);
    const line = handsLine(0.92, 0.25);
    expect(captionHits(p, MS, BAND).map((h) => h.kind)).toEqual(['hands', 'hands', 'hands']);
    expect(needY(line, 1.2)).toBeGreaterThan(roomAt(1.2));
    // The smallest n at which the room zoom 1.2 * 1.04^n leaves reaches the look down that zoom needs.
    const steps = Array.from({ length: FACES_CLEAR.zoomSteps }, (_, i) => i + 1);
    const n = steps.find((m) => needY(line, round3(1.2 * FACES_CLEAR.zoomStep ** m)) <= roomAt(round3(1.2 * FACES_CLEAR.zoomStep ** m)))!;
    expect(n).toBe(4);
    const r = facesClear(p, MS, BAND, { ok: yes });
    expect(r).toMatchObject({ changed: true, how: 'zoom', left: [] });
    const k = r.params.camera.keys[0]!;
    expect(k.zoom).toBe(round3(1.2 * FACES_CLEAR.zoomStep ** n));
    expect(k.zoom).toBeLessThanOrEqual(RENDER_LIMITS.maxZoom);
    expect(k.y).toBeGreaterThanOrEqual(needY(line, k.zoom));
    expect(k.y).toBeLessThanOrEqual(roomAt(k.zoom));
    expect(captionHits(r.params, MS, BAND)).toEqual([]);
    expect(r.notes[0]).toContain('(closer by 17% and looking down)');
    // No zoom is ever above the camera's limit, however low the people stand.
    const low = facesClear(scene(three({ height: 0.25, y: 0.97 }), [key(0, 1.8, 0, roomAt(1.8))]), MS, BAND, { ok: yes });
    for (const q of low.params.camera.keys) expect(q.zoom).toBeLessThanOrEqual(RENDER_LIMITS.maxZoom);
  });

  describe('with the top of the frame bound by something above the people', () => {
    const aspect = (sprite: string) => (sprite === LADDER ? 0.3 : null);
    const cases: [string, RenderStageParams, 'wider' | 'left'][] = [
      ['a pop over their heads', scene(three(), [key(0, 1.6)], { pops: [pop(0.3)] }), 'wider'],
      ['a tall thing the camera holds whole beside them', scene(three(), [key(0, 1.6)], { props: [thing(LADDER, 0.72, 0.76, 0.5, { held: true })] }), 'wider'],
      ['a pop high over people on a low floor, the camera wide', scene(three({ height: 0.25, y: 0.92 }), [key(0, 1)], { pops: [pop(0.12)] }), 'left'],
    ];
    it.each(cases)('never ends on a camera that keeping everyone in frame would change: %s', (_, p, want) => {
      const k0 = p.camera.keys[0]!;
      expect(keepActorsInFrame(p, aspect).changed).toBe(0);
      expect(captionHits(p, MS, BAND, { aspect }).filter((h) => h.kind !== 'prop').length).toBe(3);
      // The look down that would clear them is not open: outside the room, or a framing the frame pass would undo.
      const y = stepped(k0.y, needY(handsLine(p.actors[0]!.y, p.actors[0]!.height), k0.zoom));
      expect(y > roomAt(k0.zoom) || keepActorsInFrame(withKeys(p, [{ ...k0, y }]), aspect).changed > 0).toBe(true);
      const r = facesClear(p, MS, BAND, { aspect, ok: yes });
      expect(keepActorsInFrame(r.params, aspect).changed).toBe(0);
      if (want === 'wider') {
        expect(r).toMatchObject({ changed: true, how: 'zoom', left: [] });
        expect(r.params.camera.keys[0]!.zoom).toBeLessThan(k0.zoom);
        expect(r.notes[0]).toMatch(/^the camera re-framed \(wider by \d+% and looking down\) so no face and no hands are under the captions/);
        expect(captionHits(r.params, MS, BAND, { aspect }).filter((h) => h.kind !== 'prop')).toEqual([]);
      } else {
        expect(r.params).toBe(p);
        expect(r).toMatchObject({ changed: false, how: null });
        expect(r.notes).toHaveLength(1);
        expect(r.notes[0]).toContain('under the captions left as framed');
      }
    });
  });

  it('leaves the shot as framed, and says who is left, where no camera clears them', () => {
    // Hands so low (their line at 0.8575 of the set) that the zoom that would lift them over the band is above 2.
    const p = scene([actor('a1', 0.45, { height: 0.25, y: 0.99 }), actor('a2', 0.55, { height: 0.25, y: 0.99 })], [key(0, 2, 0, roomAt(2))]);
    expect(needY(handsLine(0.99, 0.25), RENDER_LIMITS.maxZoom)).toBeGreaterThan(roomAt(RENDER_LIMITS.maxZoom));
    const r = facesClear(p, MS, BAND, { ok: yes });
    expect(r.params).toBe(p);
    expect(r).toMatchObject({ changed: false, how: null, refused: 0 });
    expect(r.left).toEqual([
      { kind: 'hands', id: 'a1', share: 1 },
      { kind: 'hands', id: 'a2', share: 1 },
    ]);
    expect(r.notes).toEqual(['the hands of a1 (100% of its time), the hands of a2 (100% of its time) under the captions left as framed: no look down, carried opening or change of zoom that keeps the shot as good clears them (KI-739, KI-894)']);
  });

  it('keeps a re-framing that only gets a face out, and says what is left', () => {
    const p = scene([actor('a1', 0.5, { height: 0.25, y: 0.99 })], [key(0, 1)]);
    expect(captionHits(p, MS, BAND)).toEqual([{ kind: 'face', id: 'a1', share: 1 }]);
    const r = facesClear(p, MS, BAND, { ok: yes });
    expect(r).toMatchObject({ changed: true, how: 'zoom' });
    expect(r.left).toEqual([{ kind: 'hands', id: 'a1', share: 1 }]);
    expect(captionHits(r.params, MS, BAND)).toEqual(r.left);
    expect(rankLess(peopleRank(r.params, MS, BAND), peopleRank(p, MS, BAND))).toBe(true);
    expect(r.notes).toHaveLength(1);
    // Going closer does it alone: no key looks further down than the frame pass put it, and the note does not say one does.
    expect(r.notes[0]).toMatch(/^the camera re-framed \(closer by \d+%\) so less is under the captions \(the face of a1 100% of their time before; left: the hands of a1 100%\) \(KI-739, KI-894\)$/);
  });

  it('never trades one person for another: a framing that clears two and puts a third face under is not kept', () => {
    // a1 and a2 stand in the band's width with their faces under it; b stands outside it. The carried framing aims
    // right: it takes a1 and a2 out and brings b's face under.
    const p = scene([actor('a1', 0.3, { height: 0.2, y: 0.95 }), actor('a2', 0.4, { height: 0.2, y: 0.95 }), actor('b', 0.8, { height: 0.2, y: 0.95 })], [key(0, 1)]);
    const carry = { zoom: 1.6, x: roomAt(1.6), y: 0.1 };
    const carried = withKeys(p, [key(0, carry.zoom, carry.x, carry.y)]);
    expect(captionHits(p, MS, BAND).map((h) => `${h.kind} ${h.id}`)).toEqual(['face a1', 'face a2']);
    expect(captionHits(carried, MS, BAND).map((h) => `${h.kind} ${h.id}`)).toEqual(['face b']);
    expect(rankLess(peopleRank(carried, MS, BAND), peopleRank(p, MS, BAND))).toBe(true);
    const asked: StageCameraKey[][] = [];
    const r = facesClear(p, MS, BAND, { carry, ok: (_, after) => (asked.push(after.camera.keys), true) });
    // It was tried and dropped before the caller's test was ever asked about it.
    expect(asked.length).toBeGreaterThan(0);
    expect(asked.some((keys) => keys[0]!.zoom === carry.zoom && keys[0]!.x === carry.x && keys[0]!.y === carry.y)).toBe(false);
    expect(r.how).not.toBe('carry');
    expect(captionHits(r.params, MS, BAND).some((h) => h.id === 'b')).toBe(false);
  });

  it('never trades the people for an object: a look down that brings a box up under the captions is not kept', () => {
    // A small box on the floor, below the band as the shot comes. Every camera that lifts the people over the band
    // lifts the box into it.
    const p = scene(three(), [key(0, 1.6)], { props: [thing(BOX, 0.5, 0.81, 0.04)] });
    expect(captionHits(p, MS, BAND).map((h) => h.kind)).toEqual(['face', 'face', 'face']);
    const tilted = withKeys(p, [key(0, 1.6, 0, 0.064)]);
    expect(captionHits(tilted, MS, BAND)).toEqual([{ kind: 'prop', id: 'p1', share: 1 }]);
    const asked: number[] = [];
    const r = facesClear(p, MS, BAND, { ok: (_, after) => (asked.push(after.camera.keys[0]!.y), true) });
    expect(asked).not.toContain(0.064);
    expect(captionHits(r.params, MS, BAND).some((h) => h.kind === 'prop')).toBe(false);
    expect(r.params).toBe(p);
    expect(r.notes[0]).toContain('under the captions left as framed');
  });

  it("never trades one person for another's hands: an opening that gets a face out and brings the hands of someone clear until then under is not kept", () => {
    const people = [actor('a1', 0.285, { y: 0.62, height: 0.2 }), actor('a2', 0.502, { y: 0.834 }), actor('a3', 0.652, { y: 0.867, height: 0.7, enter: { atMs: 1000, from: 'none' } })];
    const p = scene(people, [key(0, 1.351, -0.045, 0.017)], { props: [thing(BOX, 0.416, 0.905, 0.06)] });
    const carry = key(0, 1.6, -0.088, -0.159);
    const named = (q: RenderStageParams) => captionHits(q, MS, BAND).map((h) => `${h.kind} ${h.id}`);
    expect(named(p)).toEqual(['face a2']);
    // The last shot's framing has a2's face out, by the people's rank the better shot, and a1's hands under.
    expect(named(withKeys(p, [carry]))).toEqual(['hands a1']);
    expect(rankLess(peopleRank(withKeys(p, [carry]), MS, BAND), peopleRank(p, MS, BAND))).toBe(true);
    const r = facesClear(p, MS, BAND, { carry, ok: yes });
    expect(r.changed).toBe(false);
    expect(r.params).toBe(p);
    expect(r.notes[0]).toMatch(/^the face of a2 \(100% of its time\) under the captions left as framed: /);
  });

  it('changes nothing the caller refuses', () => {
    const p = scene(three(), [key(0, 1.6)]);
    const r = facesClear(p, MS, BAND, { ok: () => false });
    expect(r.params).toBe(p);
    expect(r.changed).toBe(false);
    expect(r.refused).toBeGreaterThan(0);
    expect(r.refused).toBe(r.tried);
    expect(r.left.map((h) => h.id)).toEqual(['a1', 'a2', 'a3']);
    // The caller is shown the shot as it came and the candidate, people and objects untouched.
    facesClear(p, MS, BAND, {
      ok: (before, after) => {
        expect(before).toBe(p);
        expect(after.actors).toBe(p.actors);
        expect(after.camera.keys).not.toEqual(p.camera.keys);
        return false;
      },
    });
  });

  it('is settled after one go: its own result is left alone', () => {
    const shots = [
      scene(three(), [key(0, 1.6)]),
      scene(three(), [key(0, 1.6), key(2380, 2, 0, 0.165)]),
      scene(three(), [key(0, 1.6)], { pops: [pop(0.3)] }),
      scene(three({ height: 0.25, y: 0.92 }), [key(0, 1.2, 0, roomAt(1.2))]),
      scene([actor('a1', 0.5, { height: 0.25, y: 0.99 })], [key(0, 1)]),
    ];
    for (const p of shots) {
      const once = facesClear(p, MS, BAND, { ok: yes });
      expect(once.changed).toBe(true);
      const twice = facesClear(once.params, MS, BAND, { ok: yes });
      expect(twice.changed).toBe(false);
      expect(twice.params).toBe(once.params);
    }
  });

  it('returns an insert card, a shot with nobody and a shot with no camera key as they are', () => {
    const card = RenderStageParams.parse({ set: { pattern: 'sunburst', colour: '#ffffff' }, actors: [], props: [thing(BOX, 0.5, 0.95, 0.4)], pops: [], shapes: [], camera: { keys: [key(0, 1.6)] }, effects: [] });
    const empty = scene([], [key(0, 1.6)], { props: [thing(BOX, 0.5, 0.95, 0.4)] });
    const keyless = withKeys(scene(three(), [key(0, 1.6)]), []);
    for (const p of [card, empty, keyless]) {
      const r = facesClear(p, MS, BAND, { ok: yes });
      expect(r.params).toBe(p);
      expect(r).toMatchObject({ changed: false, how: null, tried: 0, notes: [], left: [] });
    }
  });

  it("opens on the last shot's framing of the place only where looking down from its own is refused", () => {
    const p = scene(three(), [key(0, 1.6), key(2000, 1.6, 0, 0.1)]);
    const carry = { zoom: 1.5, x: 0.02, y: 0.08 };
    expect(captionHits(p, MS, BAND).map((h) => h.kind)).toEqual(['hands', 'hands', 'hands']);
    // Looking down is tried first and holds: the carried framing is not used.
    const plain = facesClear(p, MS, BAND, { carry, ok: yes });
    expect(plain).toMatchObject({ changed: true, how: 'tilt', tried: 1 });
    expect(plain.params.camera.keys).toEqual([key(0, 1.6, 0, 0.064), key(2000, 1.6, 0, 0.1)]);
    // Refused (say it would leave a small jump at the cut), the shot opens on the very framing cut from.
    const r = facesClear(p, MS, BAND, { carry, ok: (_, after) => after.camera.keys[0]!.y !== 0.064 });
    expect(r).toMatchObject({ changed: true, how: 'carry', tried: 2, refused: 1, left: [] });
    expect(r.params.camera.keys[0]).toEqual(key(0, carry.zoom, carry.x, carry.y));
    expect(r.params.camera.keys.slice(1)).toEqual(p.camera.keys.slice(1));
    expect(captionHits(r.params, MS, BAND)).toEqual([]);
    expect(underMoments(r.params, MS, BAND)).toBe(0);
    // Nothing looks down after the opening, and the note does not say it does.
    expect(r.notes[0]).toContain("(opening on the last shot's framing of this place)");
    // With no framing carried, the same refusal leaves the zoom to try.
    expect(facesClear(p, MS, BAND, { ok: (_, after) => after.camera.keys[0]!.y !== 0.064 }).how).toBe('zoom');
  });

  it("tests a person at a moment exactly as the captions rule does (500 seeded shots of one person, one camera key)", () => {
    const rnd = mulberry32(739);
    const seen = { face: 0, hands: 0, clear: 0 };
    for (let n = 0; n < 500; n++) {
      const zoom = round3(1 + rnd());
      const off = () => Math.trunc((rnd() * 2 - 1) * roomAt(zoom) * 1000) / 1000;
      const height = round3(0.1 + rnd() * 0.4);
      const p = scene([actor('a1', round3(0.05 + rnd() * 0.9), { height, y: round3(0.55 + rnd() * 0.44) })], [key(0, zoom, off(), off())]);
      const hit = captionHits(p, 2000, BAND).find((h) => h.id === 'a1') ?? null;
      const at = underAt(figureAt(p.actors[0]!, 0), p.camera.keys[0]!, BAND);
      expect(hit ? hit.kind : null, `shot ${n}`).toBe(at);
      if (hit) expect(hit.share).toBe(1);
      seen[at ?? 'clear']++;
    }
    // The shots drawn cover all three answers.
    expect(seen.face).toBeGreaterThan(20);
    expect(seen.hands).toBeGreaterThan(20);
    expect(seen.clear).toBeGreaterThan(20);
  });

  it('holds its guarantees over 500 seeded shots: valid, inside the picture, never worse, no one newly under, nothing but the camera moved', () => {
    const rnd = mulberry32(894);
    const pick = <T>(xs: readonly T[]): T => xs[Math.floor(rnd() * xs.length)]!;
    const keyAt = (atMs: number): StageCameraKey => {
      const zoom = pick([1, 1, 1.2, 1.4, 1.6, 1.8, 2]);
      const off = () => Math.trunc((rnd() * 2 - 1) * roomAt(zoom) * 1000) / 1000;
      return key(atMs, zoom, off(), off());
    };
    let changed = 0;
    let cleared = 0;
    let left = 0;
    const said = { same: 0, upTo: 0 };
    for (let n = 0; n < 500; n++) {
      const feet = round3(0.6 + rnd() * 0.39);
      const height = pick([0.1, 0.13, 0.16, 0.2, 0.25, 0.3, 0.4, 0.5]);
      const count = 1 + Math.floor(rnd() * 3);
      const actors = Array.from({ length: count }, (_, j) =>
        actor(`a${j + 1}`, round3(0.2 + ((j + 0.5) / count) * 0.6 + (rnd() - 0.5) * 0.1), { height, y: feet, ...(rnd() < 0.2 ? { enter: { atMs: 1000, from: 'none' as const } } : {}), ...(rnd() < 0.2 ? { hops: [1800] } : {}) }),
      );
      const keys = rnd() < 0.5 ? [keyAt(0)] : [keyAt(0), keyAt(1500 + Math.floor(rnd() * 3) * 500)];
      const raw = scene(actors, keys, { pops: rnd() < 0.2 ? [pop(round3(0.15 + rnd() * 0.2))] : [], props: rnd() < 0.3 ? [thing(BOX, round3(0.1 + rnd() * 0.8), feet, 0.06)] : [] });
      // Half as the build hands them over (everyone already kept in frame), half as staged.
      const p = rnd() < 0.5 ? keepActorsInFrame(raw).params : raw;
      const carry = rnd() < 0.3 ? keyAt(0) : null;
      const before = captionHits(p, MS, BAND);
      const r = facesClear(p, MS, BAND, { carry, ok: yes });
      const after = captionHits(r.params, MS, BAND);
      const at = `shot ${n}`;
      expect(RenderStageParams.safeParse(r.params).success, at).toBe(true);
      expect(stageIssues(r.params, MS), at).toEqual([]);
      for (const k of r.params.camera.keys) {
        expect(k.zoom, at).toBeGreaterThanOrEqual(1);
        expect(k.zoom, at).toBeLessThanOrEqual(RENDER_LIMITS.maxZoom);
        expect(Math.abs(k.x), at).toBeLessThanOrEqual(roomAt(k.zoom) + 1e-9);
        expect(Math.abs(k.y), at).toBeLessThanOrEqual(roomAt(k.zoom) + 1e-9);
      }
      expect(rankLess(peopleRank(p, MS, BAND), peopleRank(r.params, MS, BAND)), at).toBe(false);
      const was = new Set(before.map((h) => `${h.kind} ${h.id}`));
      const wasUnder = new Set(before.map((h) => h.id));
      for (const h of after) expect(h.kind === 'face' || h.kind === 'prop' ? was.has(`${h.kind} ${h.id}`) : wasUnder.has(h.id), `${at}: ${h.kind} ${h.id} newly under`).toBe(true);
      expect(r.params.actors, at).toBe(p.actors);
      expect(r.params.props, at).toBe(p.props);
      expect(r.params.pops, at).toBe(p.pops);
      expect(r.changed, at).toBe(r.params !== p);
      expect(r.left, at).toEqual(after.filter((h) => h.kind !== 'prop'));
      if (r.changed) {
        changed++;
        expect(rankLess(peopleRank(r.params, MS, BAND), peopleRank(p, MS, BAND)), at).toBe(true);
        expect(r.notes[0], at).toMatch(/\(KI-739, KI-894\)$/);
        // The note says what the keys really did: the zoom they took (the most of them, "up to" where they differ;
        // keeping everyone in frame can even take one key wider while the rest go closer), and for a carried opening
        // whether a key after it looks further down.
        const shares = r.params.camera.keys.map((k, i) => ((d) => Math.sign(d) * Math.round(Math.abs(d) * 100))(k.zoom / p.camera.keys[i]!.zoom - 1));
        const words = [...r.notes[0]!.matchAll(/(closer|wider) by (up to )?(\d+)%/g)];
        if (r.how === 'zoom') {
          for (const [, word, upTo, share] of words) {
            const sign = word === 'closer' ? 1 : -1;
            expect(Number(share), at).toBe(Math.max(...shares.map((s) => sign * s)));
            expect(!!upTo, at).toBe(shares.some((s) => s !== sign * Number(share)));
            said[upTo ? 'upTo' : 'same']++;
          }
          expect(words.map((w) => w[1]).sort(), at).toEqual([...(shares.some((s) => s > 0) ? ['closer'] : []), ...(shares.some((s) => s < 0) ? ['wider'] : [])]);
        }
        if (r.how === 'carry') expect(r.notes[0]!.includes(' and looking down)'), at).toBe(r.params.camera.keys.some((k, i) => i > 0 && k.y > p.camera.keys[i]!.y + 1e-9));
        if (!r.left.length) cleared++;
      } else if (r.notes.length) left++;
    }
    // The draw exercises all three ends: re-framed and clear, re-framed with something left, left as framed.
    expect(changed).toBeGreaterThan(60);
    expect(cleared).toBeGreaterThan(40);
    expect(changed - cleared).toBeGreaterThan(0);
    expect(left).toBeGreaterThan(0);
    // ...and both ways a change of zoom is worded: every key by the same share, and keys by different shares.
    expect(said.same).toBeGreaterThan(0);
    expect(said.upTo).toBeGreaterThan(0);
  });
});
