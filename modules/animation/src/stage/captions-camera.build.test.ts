import { SAY_WHAT_CAPTION_LOOK, SAY_WHAT_NARRATOR, SAY_WHAT_NARRATOR_LIVING } from '@docengine/channel';
import { RENDER_LIMITS, RenderStageParams, captionBlock, narratorZone, stageIssues, type StageActor, type StageCameraKey } from '@docengine/core';
import { longestStillMs } from '@docengine/render';
import { describe, expect, it, vi } from 'vitest';
import { buildScenes } from './build.ts';
import { captionHits } from './captions.ts';
import { peopleRank, rankLess, underMoments } from './captions-camera.ts';
import { heldShortAt, type SpriteAspect } from './motion.ts';
import { cornerFrames } from './narrator.ts';
import type { PlannedScene } from './plan.ts';

/**
 * KI-894 through the scene builder: the camera pass that keeps faces and hands above the captions runs once a shot's
 * camera is final and before its cut is joined, and is kept only where the finished shot, cut and all, is no worse.
 * Every build here is made twice, with the pass and with it switched off (the shot handed back as it came, which is
 * the builder as it was before), so what the pass costs anything else is measured and not assumed.
 */

/** The pass switched off for a build, and what it answered while on. */
const pass = vi.hoisted(() => ({ off: false, answers: [] as { changed: boolean; noted: boolean; left: string[] }[] }));
vi.mock('./captions-camera.ts', async (importOriginal) => {
  const real = await importOriginal<typeof import('./captions-camera.ts')>();
  const facesClear: typeof real.facesClear = (p, sceneMs, band, o) => {
    if (pass.off) return { params: p, changed: false, notes: [], how: null, left: [], tried: 0, refused: 0 };
    const r = real.facesClear(p, sceneMs, band, o);
    pass.answers.push({ changed: r.changed, noted: r.notes.length > 0, left: r.left.map((h) => h.kind) });
    return r;
  };
  return { ...real, facesClear };
});

type Args = Parameters<typeof buildScenes>[0];
const BAND = captionBlock(SAY_WHAT_CAPTION_LOOK);
const LIVING = { ...SAY_WHAT_NARRATOR, ...SAY_WHAT_NARRATOR_LIVING };
const NARRATOR = { height: LIVING.height, scale: LIVING.scale, bleed: LIVING.bleed, aspect: 16 / 9 };
const CORNER = narratorZone(NARRATOR, 16 / 9).reserved;
const HELI = 'cast/props/helicopter.png';
const MAX_HOLD = 4000;

const built = (args: Args, off = false) => {
  pass.off = off;
  pass.answers = [];
  try {
    const b = buildScenes(args);
    return { ...b, shots: b.final.map((s) => RenderStageParams.parse(s.params)), notes: b.reports.map((r) => r.notes), answers: pass.answers };
  } finally {
    pass.off = false;
  }
};
const actor = (id: string, x: number, height: number, o: Partial<StageActor> = {}): StageActor => ({ id, poses: [{ atMs: 0, sprite: `cast/characters/${id}/base.png` }], x, y: 0.95, height, enter: { atMs: 0, from: 'none' }, hops: [], talk: [], zIndex: 10, ...o });
const key = (atMs: number, zoom = 1, x = 0, y = 0): StageCameraKey => ({ atMs, zoom, x, y, ease: 'smooth' });
const plannedAt = (i: number, startMs: number, ms: number, params: RenderStageParams): PlannedScene => {
  const id = `SH${String(i + 1).padStart(3, '0')}`;
  return { id, shotKey: id, startMs, endMs: startMs + ms, template: 'stage', params, source: 'choreography', notes: [], needs: [], fallback: null, fallbackReasons: [] };
};
const facesNote = /\(KI-739, KI-894\)$/;
const leftOut = /^re-framing for the captions left out: /;

describe('faces and hands above the captions, through the scene builder (KI-894)', () => {
  // The hangar of story 1's render 10: its reading stands people 0.13 of the frame tall on a floor line at 0.76,
  // between two painted helicopters. The choreographer's people (0.55 tall on the line 0.95) are set to that scale.
  const HANGAR = 'cast/sets/set-small-people-hangar.png';
  const STAND = { y: 0.76, x0: 0.14, x1: 0.86, person: 0.13 };
  const READ = {
    floorY: STAND.y,
    surfaces: [],
    keepClear: [
      { label: 'helicopter', x0: 0.183, x1: 0.36, box: { x0: 0.15, y0: 0.505, x1: 0.418, y1: 0.75 } },
      { label: 'helicopter', x0: 0.62, x1: 0.81, box: { x0: 0.572, y0: 0.505, x1: 0.85, y1: 0.752 } },
    ],
    stand: STAND,
  };
  const scene = (actors: StageActor[], keys: StageCameraKey[]) => RenderStageParams.parse({ set: { background: HANGAR, colour: '#ffffff' }, actors, props: [], pops: [], shapes: [], camera: { keys }, effects: [] });
  const crew = () => [actor('a1', 0.35, 0.55), actor('a2', 0.5, 0.55), actor('a3', 0.65, 0.55)];
  /** An establishing shot of the hangar with nobody in it, pushed in level, then the crew in it. */
  const hangar = (ms: [number, number]): Args => ({
    planned: [plannedAt(0, 0, ms[0], scene([], [key(0, 1.6)])), plannedAt(1, ms[0], ms[1], scene(crew(), [key(0)]))],
    has: () => true,
    anchorPath: null,
    ambient: new Map(),
    surfaces: new Map([[HANGAR, READ]]),
    maxHold: MAX_HOLD,
    motion: 'cartoon',
    grounded: true,
    places: { rooms: new Map([[HANGAR, false]]), vehicles: new Map() },
    captions: BAND,
    narrator: NARRATOR,
  });
  const faces = ['a1', 'a2', 'a3'].map((id) => ({ kind: 'face', id, share: 1 }));

  it("clears the production class: three small people on a high floor line, the camera carried in from the shot before", () => {
    const ms: [number, number] = [4000, 4000];
    const was = built(hangar(ms), true);
    const now = built(hangar(ms));
    // Without the pass: the camera is carried on from the empty shot, level, and every face is under for the whole
    // shot.
    expect(was.shots[1]!.camera.keys).toEqual([key(0, 1.6)]);
    expect(captionHits(was.shots[1]!, ms[1], BAND)).toEqual(faces);
    // With it: the crew's shot opens looking 0.064 further down, and the empty shot ends on that framing.
    expect(now.shots[1]!.camera.keys).toEqual([key(0, 1.6, 0, 0.064)]);
    expect(now.shots[0]!.camera.keys.at(-1)).toMatchObject({ zoom: 1.6, x: 0, y: 0.064 });
    expect(now.shots[0]!.camera.keys[0]).toEqual(key(0, 1.6));
    expect(now.notes[0]!.some((n) => /^ends on the next shot's framing of this place: the camera moves there over its last \d+ ms \(KI-760\)$/.test(n))).toBe(true);
    expect(now.notes[1]).toContain('the camera re-framed (looking down) so no face and no hands are under the captions (the face of a1 100%, the face of a2 100%, the face of a3 100% of their time before) (KI-739, KI-894)');
    now.shots.forEach((p, i) => {
      expect(captionHits(p, ms[i]!, BAND)).toEqual([]);
      expect(stageIssues(p, ms[i]!)).toEqual([]);
    });
    // Nobody was moved for it: the crew stand where the place's reading stood them.
    expect(now.shots[1]!.actors).toEqual(was.shots[1]!.actors);
    expect(now.shots[1]!.actors.map((a) => [a.x, a.y, a.height])).toEqual([
      [0.465, 0.76, 0.13],
      [0.5, 0.76, 0.13],
      [0.535, 0.76, 0.13],
    ]);
  });

  it('leaves the re-framing out where it would leave a small jump at the cut that the shot as it was does not have', () => {
    // The empty shot is too short to end on the crew's new framing, and the crew's shot too short to ease into it from
    // the framing cut from: re-framed, the cut would show the same picture a touch lower, a jump. The shot stays as
    // it was (faces under, still reported by the captions check) and says why.
    const ms: [number, number] = [600, 1500];
    const was = built(hangar(ms), true);
    const now = built(hangar(ms));
    // The pass did clear the shot; it is the cut that undoes it.
    expect(now.answers.filter((a) => a.changed)).toEqual([{ changed: true, noted: true, left: [] }]);
    expect(now.final).toEqual(was.final);
    expect(now.shots[1]!.camera.keys).toEqual([key(0, 1.6)]);
    expect(now.notes[1]).toContain('re-framing for the captions left out: it would have left a jump at the cut that the shot as it was does not have (KI-739, KI-894)');
    expect(now.notes[1]!.some((n) => facesNote.test(n) && !leftOut.test(n))).toBe(false);
    expect(now.notes[1]!.filter((n) => !leftOut.test(n))).toEqual(was.notes[1]);
    expect(captionHits(now.shots[1]!, ms[1], BAND)).toEqual(faces);
  });
});

/**
 * Seeded stories of one place, as the stress runs the change was measured with draw them: a set read at its own scale
 * (people from 0.1 to 0.5 of the frame tall, the floor line from 0.6 to 0.92), two to four shots of three to six
 * seconds, nobody or one to three people, one or two camera keys anywhere in the picture; the rich ones add labels,
 * hops, late entrances, a second wider pose, a pop over the heads and a helicopter the shot is about.
 */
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
const SET = 'cast/sets/set-stress-place.png';
const round3 = (v: number) => Math.round(v * 1000) / 1000;
const richAspect: SpriteAspect = (sprite) => (sprite === HELI ? 2.4 : /wide/.test(sprite) ? 0.8 : /base/.test(sprite) ? 0.42 : null);
interface Story {
  n: number;
  ms: number[];
  aspect: SpriteAspect;
  /** Fresh arguments for one build. */
  args: () => Args;
}
function stories(seed: number, count: number, rich: boolean): Story[] {
  const rnd = mulberry32(seed);
  const pick = <T>(xs: readonly T[]): T => xs[Math.floor(rnd() * xs.length)]!;
  const keyAt = (atMs: number): StageCameraKey => {
    const zoom = pick([1, 1, 1.2, 1.4, 1.6, 1.8, 2]);
    const room = Math.floor((0.5 - 0.5 / zoom) * 1000) / 1000;
    const off = () => Math.trunc((rnd() * 2 - 1) * room * 1000) / 1000;
    return key(atMs, zoom, off(), off());
  };
  const aspect: SpriteAspect = rich ? richAspect : () => null;
  const out: Story[] = [];
  for (let n = 0; n < count; n++) {
    const stand = { y: round3(0.6 + rnd() * 0.32), x0: 0.1, x1: 0.9, person: round3(pick([0.1, 0.13, 0.16, 0.2, 0.25, 0.3, 0.4, 0.5])) };
    const shots = 2 + Math.floor(rnd() * 3);
    let t = 0;
    const ms: number[] = [];
    const planned = Array.from({ length: shots }, (_, i) => {
      const len = 3000 + Math.floor(rnd() * 4) * 1000;
      const people = rnd() < 0.25 ? 0 : 1 + Math.floor(rnd() * 3);
      const xs = Array.from({ length: people }, (_, j) => round3(0.2 + ((j + 0.5) / people) * 0.6 + (rnd() - 0.5) * 0.1));
      const keys = rnd() < 0.5 ? [keyAt(0)] : [keyAt(0), keyAt(1500 + Math.floor(rnd() * 3) * 500)];
      const extra = (j: number): Partial<StageActor> =>
        !rich
          ? {}
          : {
              ...(rnd() < 0.2 ? { label: 'the pilot' } : {}),
              ...(rnd() < 0.2 ? { hops: [800] } : {}),
              ...(rnd() < 0.2 ? { enter: { atMs: 1000, from: pick(['left', 'right', 'none'] as const) } } : {}),
              ...(rnd() < 0.3 ? { poses: [{ atMs: 0, sprite: `cast/characters/a${j + 1}/base.png` }, { atMs: 1200, sprite: `cast/characters/a${j + 1}/wide.png`, ...(rnd() < 0.5 ? { scale: 0.7 } : {}) }] } : {}),
            };
      const pops = rich && people && rnd() < 0.2 ? [{ text: '5:08', x: 0.5, y: round3(0.15 + rnd() * 0.2), atMs: 500, size: 90, rotation: 0, colour: '#ffffff' }] : [];
      const props = rich && rnd() < 0.2 ? [{ id: 'p1', sprite: HELI, height: pick([0.5, 0.7, 0.9]), keys: [{ atMs: 0, x: round3(0.3 + rnd() * 0.4), y: 0.6, rotation: 0 }], arc: 0, zIndex: 5, placement: 'rests' }] : [];
      const params = RenderStageParams.parse({
        set: { background: SET, colour: '#ffffff' },
        actors: xs.map((x, j) => actor(`a${j + 1}`, x, pick([0.5, 0.55, 0.55, 0.6]), extra(j))),
        props: props.map((q) => ({ ...q, keys: q.keys.map((k) => ({ ...k, y: 0.95 - q.height / 2 })) })),
        pops,
        shapes: [],
        camera: { keys },
        effects: [],
      });
      const scene = plannedAt(i, t, len, params);
      t += len;
      ms.push(len);
      return scene;
    });
    const args = (): Args => ({
      planned: structuredClone(planned),
      has: () => true,
      anchorPath: null,
      ambient: new Map(),
      surfaces: new Map([[SET, { floorY: stand.y, surfaces: [], keepClear: [], stand, floors: [], solids: [] }]]),
      maxHold: MAX_HOLD,
      motion: 'cartoon',
      grounded: true,
      spriteAspect: aspect,
      places: { rooms: new Map([[SET, false]]), vehicles: new Map([[HELI, 'helicopter']]) },
      captions: BAND,
      narrator: NARRATOR,
      ...(rich ? { large: { sprites: new Set([HELI]), maxHeight: 0.9 }, about: new Map(planned.map((s) => [s.id, new Set([HELI])])) } : {}),
    });
    out.push({ n, ms, aspect, args });
  }
  return out;
}
const lookOf = (s: Story) => ({ aspect: s.aspect, large: new Set([HELI]) });

describe('the pass against the builder without it, over seeded stories (KI-894)', () => {
  it('changes nothing in a story with no face or hands under the captions, and nothing before the cut into the first shot it touches', { timeout: 120_000 }, () => {
    let untouched = 0;
    let touched = 0;
    for (const s of [...stories(21, 40, false), ...stories(22, 40, true)]) {
      const now = built(s.args());
      const was = built(s.args(), true);
      const first = now.answers.length ? now.notes.findIndex((notes) => notes.some((n) => facesNote.test(n) || leftOut.test(n))) : -1;
      if (!now.answers.some((a) => a.changed || a.noted)) {
        untouched++;
        expect(now.final, `story ${s.n}`).toEqual(was.final);
        expect(now.reports, `story ${s.n}`).toEqual(was.reports);
        expect(now.stills, `story ${s.n}`).toEqual(was.stills);
      } else if (first >= 0) {
        touched++;
        // Only the shot it re-frames and the end of the shot cut from can differ; the shots before those never do.
        for (let i = 0; i < first - 1; i++) expect(now.final[i], `story ${s.n} shot ${i + 1}`).toEqual(was.final[i]);
      }
    }
    expect(untouched).toBeGreaterThan(50);
    expect(touched).toBeGreaterThan(5);
  });

  it('keeps the shot as it was where the cut, once joined, clears the people by itself', { timeout: 60_000 }, () => {
    // The 202nd rich story of seed 3. Its second shot opens on the last shot's framing and its first move is then left
    // out (KI-825), which clears the one person in it; the pass, working before the cut is joined, only gets their
    // face out and leaves their hands under. Finished both ways, the shot as it was is the clearer one.
    const s = stories(3, 202, true)[201]!;
    const was = built(s.args(), true);
    const now = built(s.args());
    expect(now.answers).toContainEqual({ changed: true, noted: true, left: ['hands'] });
    expect(now.final).toEqual(was.final);
    expect(captionHits(now.shots[1]!, s.ms[1]!, BAND, lookOf(s))).toEqual([]);
    expect(now.notes[1]).toContain('re-framing for the captions left out: once the cut is joined the shot as it was is as clear of the captions (KI-739, KI-894)');
    expect(now.notes[1]!.some((n) => /its first move left out: the camera holds the framing it opened on \(KI-825\)$/.test(n))).toBe(true);
    expect(now.notes[1]!.some((n) => facesNote.test(n) && !leftOut.test(n))).toBe(false);
    expect(now.notes[1]!.filter((n) => !leftOut.test(n))).toEqual(was.notes[1]);
  });

  it('leaves the re-framing out where the cut would be left a wobble of the camera, and says that is why', { timeout: 60_000 }, () => {
    // The 62nd rich story of seed 4. Re-framed, its second shot has fewer people under the captions, but the cut
    // joined to that camera wobbles where the shot as it was does not: the shot stays as it was, and the note names
    // the wobble (not a jump: the cut is no small jump either way).
    const s = stories(4, 62, true)[61]!;
    const was = built(s.args(), true);
    const now = built(s.args());
    expect(now.final[1]).toEqual(was.final[1]);
    expect(now.final[0]).toEqual(was.final[0]);
    expect(now.notes[1]).toContain('re-framing for the captions left out: it would have left a wobble of the camera that the shot as it was does not have (KI-739, KI-894)');
    expect(now.notes[1]!.some((n) => facesNote.test(n) && !leftOut.test(n))).toBe(false);
    expect(now.notes[1]!.filter((n) => !leftOut.test(n))).toEqual(was.notes[1]);
  });

  it('says nothing was re-framed where both ways of finishing the shot come to the same clear shot', { timeout: 60_000 }, () => {
    // The 235th rich story of seed 1. Its second shot, as paced, has one person's hands under the captions, and the
    // pass looks down and clears them. The cut then joins either camera to the last shot's framing, where nobody is
    // under: the two finishes are level, so the shot as it was is the one kept and no re-framing is reported.
    const s = stories(1, 235, true)[234]!;
    const was = built(s.args(), true);
    const now = built(s.args());
    expect(now.answers.some((x) => x.changed && x.noted && !x.left.length)).toBe(true);
    expect(now.final).toEqual(was.final);
    expect(captionHits(now.shots[1]!, s.ms[1]!, BAND, lookOf(s))).toEqual([]);
    expect(now.notes[1]).toContain('re-framing for the captions left out: once the cut is joined the shot as it was is as clear of the captions (KI-739, KI-894)');
    expect(now.notes[1]!.some((n) => facesNote.test(n) && !leftOut.test(n))).toBe(false);
    expect(now.notes[1]!.filter((n) => !leftOut.test(n))).toEqual(was.notes[1]);
  });

  it("opens on the last shot's framing of the place where no look down or change of zoom from its own clears the hands", { timeout: 60_000 }, () => {
    // The 5th rich story of seed 1. Its fourth shot cuts out from the last shot's framing and holds there, the one
    // person's hands under the captions for the whole shot, and nothing tried from that framing clears them and keeps
    // the shot as good. The last shot's own framing does, and a cut to the very framing cut from is no jump.
    const s = stories(1, 5, true)[4]!;
    const was = built(s.args(), true);
    const now = built(s.args());
    const hitsOf = (p: RenderStageParams) => captionHits(p, s.ms[3]!, BAND, lookOf(s)).map((h) => `${h.kind} ${h.id} ${Math.round(h.share * 100)}%`);
    expect(was.shots[3]!.camera.keys).toMatchObject([{ atMs: 0, zoom: 1.191, x: -0.024, y: 0.08 }]);
    expect(hitsOf(was.shots[3]!)).toEqual(['hands a1 100%']);
    const last = now.shots[2]!.camera.keys.at(-1)!;
    expect(now.shots[3]!.camera.keys).toMatchObject([{ atMs: 0, zoom: last.zoom, x: last.x, y: last.y }]);
    expect(now.shots[3]!.camera.keys).toMatchObject([{ zoom: 1.667, x: 0.014, y: 0.2 }]);
    expect(hitsOf(now.shots[3]!)).toEqual([]);
    expect(now.notes[3]!.filter((n) => facesNote.test(n))).toEqual([
      "the camera re-framed (opening on the last shot's framing of this place) so no face and no hands are under the captions (the hands of a1 100% of their time before) (KI-739, KI-894)",
    ]);
    expect(now.final.slice(0, 3)).toEqual(was.final.slice(0, 3));
  });

  it('keeps a plain cut out plain: an opening a little off the framing cut from is passed over for a plain change of size', { timeout: 60_000 }, () => {
    // The 93rd rich story of seed 1. Its second shot cuts out, plainly, from zoom 2 to the whole place, three faces
    // under the captions for a third of it. Opening on the last shot's framing and then looking down would clear more,
    // but it is neither the framing cut from nor a plain change of it: a small jump at the cut. The pass goes on to
    // the closer framing that is still a plain cut out, and gets every face out.
    const s = stories(1, 93, true)[92]!;
    const was = built(s.args(), true);
    const now = built(s.args());
    const kindsOf = (p: RenderStageParams) => captionHits(p, s.ms[1]!, BAND, lookOf(s)).map((h) => `${h.kind} ${h.id}`);
    expect(was.shots[0]!.camera.keys.at(-1)).toMatchObject({ zoom: 2, x: 0.022, y: 0.25 });
    expect(was.shots[1]!.camera.keys[0]).toMatchObject({ atMs: 0, zoom: 1, x: 0, y: 0 });
    expect(kindsOf(was.shots[1]!)).toEqual(['face a1', 'face a2', 'face a3']);
    expect(now.shots[1]!.camera.keys[0]).toMatchObject({ atMs: 0, zoom: 1.48, x: 0, y: 0.162 });
    expect(now.shots[1]!.camera.keys.slice(1)).toEqual(was.shots[1]!.camera.keys.slice(1));
    expect(kindsOf(now.shots[1]!)).toEqual(['hands a1', 'hands a2', 'hands a3']);
    expect(now.notes[1]!.filter((n) => facesNote.test(n))).toHaveLength(1);
    // Only the opening went closer (the later keys are as they were), and the note says so: "up to".
    expect(now.notes[1]!.find((n) => facesNote.test(n))).toMatch(/^the camera re-framed \(closer by up to 48% and looking down\) so less is under the captions \(the face of a1 /);
    expect(now.final[0]).toEqual(was.final[0]);
  });

  it("puts nothing in the narrator's corner that was not there without it", { timeout: 120_000 }, () => {
    let reframed = 0;
    for (const s of stories(23, 60, true)) {
      const now = built(s.args());
      const was = built(s.args(), true);
      now.shots.forEach((p, i) => {
        const before = new Set(cornerFrames(was.shots[i]!, s.ms[i]!, CORNER, RENDER_LIMITS.fps, 'clear', s.aspect, 'cartoon'));
        expect(cornerFrames(p, s.ms[i]!, CORNER, RENDER_LIMITS.fps, 'clear', s.aspect, 'cartoon').filter((frame) => !before.has(frame)), `story ${s.n} shot ${i + 1}`).toEqual([]);
        if (now.notes[i]!.some((n) => /^the camera re-framed/.test(n))) reframed++;
      });
    }
    expect(reframed).toBeGreaterThan(5);
  });

  it('never leaves a shot worse off over 200 seeded stories: the people under the captions, validity, the corner, who is held, the stillness', { timeout: 240_000 }, () => {
    const notHeld = (p: RenderStageParams, ms: number, aspect: SpriteAspect) => {
      let n = 0;
      if (p.actors.length) for (let at = 0; at < ms; at += 100) if (heldShortAt(p, at, aspect) > 0) n++;
      return n;
    };
    // The people by the captions rule itself: faces under, people under, the sum of their shares. The rank's count of
    // moments inside the pass's own margin above the band is left out: a later shot the rule passes, opening on a
    // re-framed shot's framing, can sit in that margin, and the pass leaves a shot the rule passes alone.
    const byRule = (p: RenderStageParams, ms: number, look: ReturnType<typeof lookOf>) => {
      const [faces, people, , shares] = peopleRank(p, ms, BAND, look);
      return [faces, people, shares];
    };
    const count = { shots: 0, reframed: 0, cleared: 0, leftOut: 0, hitBefore: 0, hitAfter: 0 };
    for (const s of [...stories(24, 100, false), ...stories(25, 100, true)]) {
      const now = built(s.args());
      const was = built(s.args(), true);
      const look = lookOf(s);
      now.shots.forEach((p, i) => {
        const [ms, old, at] = [s.ms[i]!, was.shots[i]!, `story ${s.n} shot ${i + 1}`];
        count.shots++;
        expect(rankLess(byRule(old, ms, look), byRule(p, ms, look)), `${at}: more under the captions by the rule`).toBe(false);
        expect(underMoments(p, ms, BAND, s.aspect), `${at}: moments under the captions`).toBeLessThanOrEqual(underMoments(old, ms, BAND, s.aspect));
        expect(stageIssues(p, ms), at).toEqual([]);
        expect(cornerFrames(p, ms, CORNER, RENDER_LIMITS.fps, 'clear', s.aspect, 'cartoon').length, `${at}: corner frames`).toBeLessThanOrEqual(cornerFrames(old, ms, CORNER, RENDER_LIMITS.fps, 'clear', s.aspect, 'cartoon').length);
        expect(notHeld(p, ms, s.aspect), `${at}: moments someone is not held`).toBeLessThanOrEqual(notHeld(old, ms, s.aspect));
        expect(longestStillMs(p, ms, 'cartoon'), `${at}: stillness`).toBeLessThanOrEqual(longestStillMs(old, ms, 'cartoon'));
        // Only the camera is the pass's to move.
        expect(p.actors, at).toEqual(old.actors);
        expect(p.props, at).toEqual(old.props);
        const people = (q: RenderStageParams) => captionHits(q, ms, BAND, look).filter((h) => h.kind !== 'prop').length;
        if (people(old)) count.hitBefore++;
        if (people(p)) count.hitAfter++;
        if (now.notes[i]!.some((n) => /^the camera re-framed/.test(n))) count.reframed++;
        if (now.notes[i]!.some((n) => /^the camera re-framed .* so no face and no hands are under/.test(n))) count.cleared++;
        if (now.notes[i]!.some((n) => leftOut.test(n))) count.leftOut++;
      });
    }
    // The draw has work for the pass, and the pass does it.
    expect(count.shots).toBeGreaterThan(500);
    expect(count.hitBefore).toBeGreaterThan(15);
    expect(count.reframed).toBeGreaterThan(10);
    expect(count.cleared).toBeGreaterThan(10);
    expect(count.hitAfter).toBeLessThan(count.hitBefore / 2);
  });
});
