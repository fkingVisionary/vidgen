import { SAY_WHAT_CAPTION_LOOK, SAY_WHAT_NARRATOR, SAY_WHAT_NARRATOR_LIVING } from '@docengine/channel';
import { RenderStageParams, captionBlock, type StageActor, type StageCameraKey } from '@docengine/core';
import { describe, expect, it, vi } from 'vitest';
import { buildScenes, type FacesOff } from './build.ts';
import { captionHits } from './captions.ts';
import { continuityFlags } from './continuity.ts';
import type { SpriteAspect } from './motion.ts';
import type { PlannedScene } from './plan.ts';

/**
 * KI-894, second step, through the scene builder: the camera pass that keeps faces and hands above the captions never
 * costs a person popping up from nothing or shrinking away to nothing. The story built with the pass is held against
 * the story built without it, by who the continuity check reports as POP and GONE (what the render reports), and where
 * the pass has one more it gives way, shot by shot, and at the last the story without it is the one shown. Every story
 * here is built three ways: as the builder builds it, with the pass on everywhere and nothing held against it (the
 * first step as it shipped), and with the pass off everywhere. A story is held so as built and in each other way a
 * viewer can be shown it: with the narrator away for a shot he may step aside for, and on for it all the same.
 */

/**
 * What a build did: the builder's passes over the story (it reads the story's sets once at the head of each), and
 * whether the captions pass was asked about any shot in the pass running. `refuse` makes the step that gives people a
 * way off give none in a pass the captions pass was asked in: the fault the fall-back is for, which no seeded story
 * shows; `refuseAt` does so in the shots of the sets it names, in the passes it names (the builder's passes over the
 * story, counted from 1). `handBack` makes the captions pass hand every shot back as it came, which is the builder as
 * it was before the pass (captions-camera.build.test.ts switches it off the same way).
 */
const seen = vi.hoisted(() => ({ passes: 0, asked: false, refuse: false, refuseAt: null as null | ((set: string | undefined, pass: number) => boolean), handBack: false }));
vi.mock('./motion.ts', async (original) => {
  const real = await original<typeof import('./motion.ts')>();
  const withSets: typeof real.withSets = (...args) => {
    seen.passes++;
    seen.asked = false;
    return real.withSets(...args);
  };
  return { ...real, withSets };
});
vi.mock('./captions-camera.ts', async (original) => {
  const real = await original<typeof import('./captions-camera.ts')>();
  const facesClear: typeof real.facesClear = (p, ...rest) => {
    seen.asked = true;
    return seen.handBack ? { params: p, changed: false, notes: [], how: null, left: [], tried: 0, refused: 0 } : real.facesClear(p, ...rest);
  };
  return { ...real, facesClear };
});
vi.mock('./places.ts', async (original) => {
  const real = await original<typeof import('./places.ts')>();
  const noPopAways: typeof real.noPopAways = (p, ...rest) => ((seen.refuse || seen.refuseAt?.(p.set.background, seen.passes)) && seen.asked ? { params: p, notes: [] } : real.noPopAways(p, ...rest));
  return { ...real, noPopAways };
});

type Args = Parameters<typeof buildScenes>[0];
const BAND = captionBlock(SAY_WHAT_CAPTION_LOOK);
const LIVING = { ...SAY_WHAT_NARRATOR, ...SAY_WHAT_NARRATOR_LIVING };
const NARRATOR = { height: LIVING.height, scale: LIVING.scale, bleed: LIVING.bleed, aspect: 16 / 9 };
const HELI = 'cast/props/helicopter.png';
const SET = 'cast/sets/set-stress-place.png';
const MAX_HOLD = 4000;

/** One build of a story: guarded, as the builder builds it, or with the pass off in the shots named ('all': each). */
const built = (args: Args, off?: FacesOff) => {
  seen.passes = 0;
  const b = buildScenes(args, off);
  // Who the continuity check reports popping up from nothing or shrinking away to nothing, as the render reads them.
  const pops = continuityFlags(b.final)
    .filter((f) => f.kind === 'POP' || f.kind === 'GONE')
    .map((f) => `${f.kind} ${f.scene} ${f.who}`);
  return { raw: b, final: b.final, shots: b.final.map((s) => RenderStageParams.parse(s.params)), notes: b.reports.map((r) => r.notes), pops, passes: seen.passes };
};
/** The first step as it shipped: the pass on in every shot, nothing held against it. */
const UNGUARDED: FacesOff = new Set();
/**
 * Who the continuity check reports popping up or shrinking away in a build's story as it is played with the narrator
 * away for a shot (the build's aside for it, and the next shot as the aside carries into it), or `on` for it all the
 * same (its stay, the cuts it names dipping through black), as the narrator's plan plays them (narrator.ts narrate). A
 * build with no such play of the shot shows it as built.
 */
const playPops = (b: ReturnType<typeof buildScenes>, id: string, on: boolean): string[] => {
  const aside = b.asides?.get(id);
  const stay = aside?.stay;
  const away = aside ? b.final.map((s) => (s.id === id ? { ...s, params: aside.params } : s.id === aside.next?.id ? { ...s, params: aside.next.params } : s)) : b.final;
  const there = stay ? b.final.map((s) => (s.id === id ? { ...s, params: stay.params, ...(stay.dips ? { transitionIn: 'dip' as const } : {}) } : s.id === stay.dipsNext ? { ...s, transitionIn: 'dip' as const } : s)) : b.final;
  return continuityFlags(on ? there : away)
    .filter((f) => f.kind === 'POP' || f.kind === 'GONE')
    .map((f) => `${f.kind} ${f.scene} ${f.who}`);
};
/** The same over every play of the shots any of `bs` has another play of, each pop named by its play: those of `b`. */
const playsPops = (b: ReturnType<typeof buildScenes>, ...bs: ReturnType<typeof buildScenes>[]): string[] =>
  [...new Set([b, ...bs].flatMap((x) => [...(x.asides?.keys() ?? [])]))].flatMap((id) => [false, true].flatMap((on) => playPops(b, id, on).map((p) => `${on ? 'on' : 'away'} for ${id}: ${p}`)));
/** What of `xs` is not in `than`, each counted as often as it stands there. */
const moreThan = (xs: readonly string[], than: readonly string[]): string[] => {
  const left = [...than];
  return xs.filter((x) => {
    const i = left.indexOf(x);
    if (i >= 0) left.splice(i, 1);
    return i < 0;
  });
};
const reframed = /^the camera re-framed .* \(KI-739, KI-894\)$/;
/** Who pops in plain seed 12's story 58 as built, with the pass and without it. */
const POPS = ['POP SH003 a1', 'GONE SH001 a1'];
const gaveWay = /^re-framing for the captions left out: (it|the re-framings of its place together) would have had someone (pop up from nothing|shrink away to nothing) in SH\d+.* \(KI-739, KI-894\)$/;
const fellBack = /^re-framing for the captions left out: the story would still have had someone .*, so none is kept in it \(KI-739, KI-894\)$/;

/**
 * The seeded stories of captions-camera.build.test.ts, draw for draw (mulberry32, so every machine draws the same):
 * two to four shots of one place on a random floor line at a random scale, up to three people a shot, a camera pushed
 * in up to 2x and looking anywhere its zoom allows; the rich draw adds labels, hops, late entrances, a second wider
 * pose, a pop over the heads and a helicopter the shot is about. The stories the first step cost a person in were
 * found in these: rich seed 3, stories 6 and 105 (someone shrinks away), rich seed 4, stories 3 and 72 (someone pops
 * up); and those it cost a person in only where the narrator is on for a shot he may step aside for: plain seed 12,
 * story 58, and rich seed 11, story 117 (someone shrinks away).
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
const round3 = (v: number) => Math.round(v * 1000) / 1000;
const actor = (id: string, x: number, height: number, o: Partial<StageActor> = {}): StageActor => ({ id, poses: [{ atMs: 0, sprite: `cast/characters/${id}/base.png` }], x, y: 0.95, height, enter: { atMs: 0, from: 'none' }, hops: [], talk: [], zIndex: 10, ...o });
const key = (atMs: number, zoom = 1, x = 0, y = 0): StageCameraKey => ({ atMs, zoom, x, y, ease: 'smooth' });
const plannedAt = (i: number, startMs: number, ms: number, params: RenderStageParams): PlannedScene => {
  const id = `SH${String(i + 1).padStart(3, '0')}`;
  return { id, shotKey: id, startMs, endMs: startMs + ms, template: 'stage', params, source: 'choreography', notes: [], needs: [], fallback: null, fallbackReasons: [] };
};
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
const story = (seed: number, n: number): Story => stories(seed, n + 1, true)[n]!;
/**
 * `n` of a rich seed's stories from the `from`th on, played one after another in the first one's place: one longer
 * story of one place.
 */
const chained = (seed: number, from: number, n: number): Args => {
  const parts = stories(seed, from + n, true).slice(from);
  let t = 0;
  const planned = parts
    .flatMap((s) => s.args().planned)
    .map((p, i) => {
      const ms = p.endMs - p.startMs;
      const q = plannedAt(i, t, ms, RenderStageParams.parse(p.params));
      t += ms;
      return q;
    });
  return { ...parts[0]!.args(), planned, about: new Map(planned.map((s) => [s.id, new Set([HELI])])) };
};

/** The people a shot has under the captions, by the captions rule. */
const under = (s: Story, p: RenderStageParams, i: number) => captionHits(p, s.ms[i]!, BAND, { aspect: s.aspect, large: new Set([HELI]) }).filter((h) => h.kind !== 'prop');

describe('faces above the captions never cost a person popping up or shrinking away (KI-894, second step)', () => {
  it('gives the re-framing up in the shot it would have had someone shrink away in, says so, and keeps the others', () => {
    const s = story(3, 105);
    const [off, on, now] = [built(s.args(), 'all'), built(s.args(), UNGUARDED), built(s.args())];
    // Without the pass one of the first shot's three has no way off clear of the narrator's corner and shrinks away;
    // another, with no other way off, stays to the shot's end, the cut after it dipping through black (KI-884).
    expect(off.pops).toEqual(['GONE SH001 a1']);
    expect(off.notes[0]!.some((n) => /^1 person\(s\) with no other way off stay to the end of the shot, .* \(KI-884\)$/.test(n))).toBe(true);
    // With the pass on everywhere the first shot is re-framed clear of the captions, and staying to its end would put
    // that person back under them: the step refuses, and they shrink away too.
    expect(on.notes[0]!.some((n) => reframed.test(n))).toBe(true);
    expect(under(s, on.shots[0]!, 0)).toEqual([]);
    expect(on.pops).toEqual(['GONE SH001 a1', 'GONE SH001 a2']);
    // As built: no one shrinks away whom the story without the pass keeps. The first shot is the one without the pass,
    // its three people under the captions as they were, and it says why.
    expect(now.pops).toEqual(['GONE SH001 a1']);
    expect(now.shots[0]).toEqual(off.shots[0]);
    expect(under(s, now.shots[0]!, 0).map((h) => h.id)).toEqual(['a1', 'a2', 'a3']);
    expect(now.notes[0]).toContain('re-framing for the captions left out: it would have had someone shrink away to nothing in SH001 (KI-739, KI-894)');
    expect(now.notes[0]!.some((n) => reframed.test(n))).toBe(false);
    // The place's other re-framing cost no one, so it is kept: the last shot's hands are still clear of the captions.
    expect(now.notes.map((ns) => ns.filter((n) => gaveWay.test(n)).length)).toEqual([1, 0, 0, 0]);
    expect(now.notes[3]).toContain('the camera re-framed (looking down) so no face and no hands are under the captions (the hands of a1 100% of their time before) (KI-739, KI-894)');
    expect(under(s, off.shots[3]!, 3).map((h) => `${h.kind} ${h.id}`)).toEqual(['hands a1']);
    expect(under(s, now.shots[3]!, 3)).toEqual([]);
    // Built three times: as ever, without the pass, and with the pass given up in the first shot.
    expect([off.passes, on.passes, now.passes]).toEqual([1, 1, 3]);
  });

  it('gives the re-framing up in the shot it would have had someone pop up in, and says so', () => {
    const s = story(4, 3);
    const [off, on, now] = [built(s.args(), 'all'), built(s.args(), UNGUARDED), built(s.args())];
    // Without the pass two of the first shot's people are there from its first frame (KI-827). With it on everywhere
    // the shot is re-framed, less under the captions, and one of the two would be under them from the first frame: the
    // step refuses, and they pop up from nothing.
    expect(off.pops).toEqual(['POP SH004 a1', 'POP SH004 a2', 'GONE SH001 a1']);
    expect(off.notes[0]).toContain('2 person(s) there from the first frame rather than pop up from nothing where they stand (KI-827)');
    expect(on.notes[0]!.some((n) => reframed.test(n))).toBe(true);
    expect(moreThan(on.pops, off.pops)).toEqual(['POP SH001 a1']);
    // As built: the story without the pass in every shot, the first saying what was left out and why.
    expect(now.pops).toEqual(off.pops);
    expect(now.shots).toEqual(off.shots);
    expect(now.notes[0]).toContain('re-framing for the captions left out: it would have had someone pop up from nothing in SH001 (KI-739, KI-894)');
    expect(now.notes.map((ns) => ns.filter((n) => gaveWay.test(n)).length)).toEqual([1, 0, 0, 0]);
    expect(now.notes.flat().some((n) => reframed.test(n))).toBe(false);
  });

  it('gives the re-framing up where it would cost the way a shot is played with the narrator on for it', () => {
    const s = stories(12, 59, false)[58]!;
    const [off, on, now] = [built(s.args(), 'all'), built(s.args(), UNGUARDED), built(s.args())];
    // As built the story is no worse for the pass: the same one pops up and the same one shrinks away.
    expect([off.pops, on.pops]).toEqual([POPS, POPS]);
    // Without the pass, where the narrator is on for the first shot all the same, the one with no way off clear of his
    // corner stays to its end, the cut after it dipping through black (KI-884): no one shrinks away.
    expect(off.raw.asides?.get('SH001')?.stay?.dipsNext).toBe('SH002');
    expect(playPops(off.raw, 'SH001', true)).toEqual(['POP SH003 a1']);
    // With the pass on everywhere the first shot is re-framed, and staying to its end would put that person under the
    // captions: the build has no such play of the shot, and with him on for it they shrink away as built.
    expect(on.notes[0]!.some((n) => reframed.test(n))).toBe(true);
    expect(on.raw.asides?.get('SH001')?.stay).toBeUndefined();
    expect(playPops(on.raw, 'SH001', true)).toEqual(POPS);
    // As built: the re-framing is given up in that shot, which says so, and the story is the one without the pass, that
    // play of it with the rest.
    expect(now.raw.asides).toEqual(off.raw.asides);
    expect(playPops(now.raw, 'SH001', true)).toEqual(['POP SH003 a1']);
    expect(now.shots).toEqual(off.shots);
    expect(now.notes[0]).toContain('re-framing for the captions left out: it would have had someone shrink away to nothing in SH001 (KI-739, KI-894)');
    expect(now.notes.flat().some((n) => reframed.test(n))).toBe(false);
    expect([off.passes, on.passes, now.passes]).toEqual([1, 1, 3]);
  });

  it('gives it up as well where the play it leaves of the shot has someone shrink away whom the play without it keeps', () => {
    const s = story(11, 117);
    const [off, on, now] = [built(s.args(), 'all'), built(s.args(), UNGUARDED), built(s.args())];
    // As built one of the second shot's people pops up and shrinks away, pass or no pass; with the narrator on for it
    // they are there from its first frame to its last (KI-884), the cuts around it dipping through black.
    expect([off.pops, on.pops]).toEqual([['POP SH002 a1', 'GONE SH002 a1'], ['POP SH002 a1', 'GONE SH002 a1']]);
    expect(playPops(off.raw, 'SH002', true)).toEqual([]);
    // With the pass on everywhere the shot is re-framed, and that play keeps them from its first frame only.
    expect(on.notes[1]!.some((n) => reframed.test(n))).toBe(true);
    expect(playPops(on.raw, 'SH002', true)).toEqual(['GONE SH002 a1']);
    // As built: the re-framing given up in that shot, and no one shrinks away with him on for it.
    expect(playPops(now.raw, 'SH002', true)).toEqual([]);
    expect(now.notes[1]).toContain('re-framing for the captions left out: it would have had someone shrink away to nothing in SH002 (KI-739, KI-894)');
    expect(now.notes[1]!.some((n) => reframed.test(n))).toBe(false);
  });

  it('gives the re-framing up where it would cost the way a shot is played with the narrator away for it', () => {
    // No seeded story's pass costs that play alone, so the step that keeps a person to a shot's end refuses here, at
    // its second call of the first build only: the one that makes the first shot's play with the narrator away.
    const s = story(3, 46);
    const refusingThere = <T>(run: () => T): T => {
      let calls = 0;
      seen.refuseAt = (_set, pass) => pass === 1 && ++calls === 2;
      try {
        return run();
      } finally {
        seen.refuseAt = null;
      }
    };
    const off = built(s.args(), 'all');
    const on = refusingThere(() => built(s.args(), UNGUARDED));
    // As built the story is no worse for the pass, which re-frames its first shot. Without the pass that shot has a
    // play for the narrator stepping aside, in which the one with no way off clear of his corner goes by it (KI-822);
    // with it the build has no such play, and with him away they shrink away as built.
    expect(on.notes.map((ns) => ns.some((n) => reframed.test(n)))).toEqual([true, false]);
    expect([off.pops, on.pops]).toEqual([['GONE SH001 a1'], ['GONE SH001 a1']]);
    expect([off.raw.asides, on.raw.asides].map((m) => [...(m?.keys() ?? [])])).toEqual([['SH001'], []]);
    expect([playPops(off.raw, 'SH001', false), playPops(on.raw, 'SH001', false)]).toEqual([[], ['GONE SH001 a1']]);
    expect(moreThan(playsPops(on.raw, off.raw), playsPops(off.raw, on.raw))).toEqual(['away for SH001: GONE SH001 a1']);
    // As built: the story is read over the plays of both builds, the re-framing is given up in that shot, which says
    // so, and the story is the one without the pass, that play of it with the rest.
    const now = refusingThere(() => built(s.args()));
    expect(now.passes).toBe(3);
    expect(now.raw.asides).toEqual(off.raw.asides);
    expect(playPops(now.raw, 'SH001', false)).toEqual([]);
    expect(now.final).toEqual(off.final);
    expect(now.notes).toEqual([[...off.notes[0]!, 're-framing for the captions left out: it would have had someone shrink away to nothing in SH001 (KI-739, KI-894)'], off.notes[1]]);
  });

  it('says, where every re-framing of a place gives way for someone popping in a shot that was not re-framed, that which of them it was is not known', () => {
    const [off, on, now] = [built(chained(3, 12, 4), 'all'), built(chained(3, 12, 4), UNGUARDED), built(chained(3, 12, 4))];
    expect(on.notes.flatMap((ns, i) => (ns.some((n) => reframed.test(n)) ? [i + 1] : []))).toEqual([2, 11]);
    expect(moreThan(on.pops, off.pops)).toEqual(['GONE SH004 a3']);
    expect(now.passes).toBe(3);
    expect(now.final).toEqual(off.final);
    const note = 're-framing for the captions left out: the re-framings of its place together would have had someone shrink away to nothing in SH004, and which of them would is not known (KI-739, KI-894)';
    expect(now.notes.map((ns) => ns.filter((n) => gaveWay.test(n)))).toEqual(now.notes.map((_, i) => (i === 1 || i === 10 ? [note] : [])));
    expect(now.notes.flat().some((n) => /left out: it would have had someone/.test(n))).toBe(false);
  });

  it('builds a story once where the pass re-frames nothing in it, and once where it does and no one pops in it at all', () => {
    // No face and no hands under the captions anywhere: nothing for the pass to do.
    const plain = story(3, 0);
    const [was, now] = [built(plain.args(), UNGUARDED), built(plain.args())];
    expect(now.notes.flat().some((n) => reframed.test(n))).toBe(false);
    expect([was.passes, now.passes]).toEqual([1, 1]);
    expect(now.raw).toEqual(was.raw);
    // A shot re-framed clear, and nobody popping up or shrinking away in the story: nothing to hold it against.
    const clear = story(3, 12);
    const [on, kept] = [built(clear.args(), UNGUARDED), built(clear.args())];
    expect(kept.notes[1]!.some((n) => reframed.test(n))).toBe(true);
    expect(kept.pops).toEqual([]);
    expect([on.passes, kept.passes]).toEqual([1, 1]);
    expect(kept.raw).toEqual(on.raw);
  });

  it('builds it once more, without the pass, where a shot is re-framed and someone pops, and keeps the pass where that is no one new', () => {
    const s = story(3, 21);
    const [off, on, now] = [built(s.args(), 'all'), built(s.args(), UNGUARDED), built(s.args())];
    expect(now.notes[2]!.some((n) => reframed.test(n))).toBe(true);
    // The one who shrinks away does so without the pass as well.
    expect([off.pops, on.pops, now.pops]).toEqual([['GONE SH001 a1'], ['GONE SH001 a1'], ['GONE SH001 a1']]);
    expect([off.passes, on.passes, now.passes]).toEqual([1, 1, 2]);
    expect(now.raw).toEqual(on.raw);
    expect(now.notes.flat().some((n) => gaveWay.test(n) || fellBack.test(n))).toBe(false);
  });

  // The fall-back. No seeded story reaches it (the pass giving way in the shot someone pops in has been enough in every
  // one), so the step that gives people a way off is made to give none in any pass over the story the captions pass is
  // asked in: whichever shots give way, more people shrink away than in the story without the pass.
  const refusing = <T>(run: () => T): T => {
    seen.refuse = true;
    try {
      return run();
    } finally {
      seen.refuse = false;
    }
  };

  it('shows the story without the pass where no re-framing of the place is left to give way and someone would still pop', () => {
    const s = story(3, 6);
    const off = built(s.args(), 'all');
    const [on, now] = refusing(() => [built(s.args(), UNGUARDED), built(s.args())]);
    expect(moreThan(on.pops, off.pops)).toEqual(['GONE SH001 a1']);
    // Built as ever, without the pass, and with the one re-framing given up: someone still shrinks away, and the
    // place has no other re-framing. The story is the one without the pass, the shot saying so.
    const note = 're-framing for the captions left out: the story would still have had someone shrink away to nothing in SH001, so none is kept in it (KI-739, KI-894)';
    expect(now.passes).toBe(3);
    expect(now.final).toEqual(off.final);
    expect(now.pops).toEqual(off.pops);
    expect(now.notes).toEqual([[...off.notes[0]!, note], off.notes[1]]);
  });

  it('shows the story without the pass once the pass has given way twice and someone would still pop', () => {
    const s = story(3, 105);
    const off = built(s.args(), 'all');
    const [on, now] = refusing(() => [built(s.args(), UNGUARDED), built(s.args())]);
    expect(moreThan(on.pops, off.pops)).toEqual(['GONE SH001 a2', 'GONE SH001 a3']);
    // Built as ever and without the pass; then with the first shot's re-framing given up, then with the place's other
    // one given up too; and no more: the story without the pass, both shots a build had re-framed saying so.
    const note = 're-framing for the captions left out: the story would still have had someone shrink away to nothing in SH001, so none is kept in it (KI-739, KI-894)';
    expect(now.passes).toBe(4);
    expect(now.final).toEqual(off.final);
    expect(now.pops).toEqual(['GONE SH001 a1']);
    expect(now.notes).toEqual([[...off.notes[0]!, note], off.notes[1], off.notes[2], [...off.notes[3]!, note]]);
    expect(now.notes.flat().filter((n) => fellBack.test(n))).toEqual([note, note]);
    expect(now.notes.flat().some((n) => gaveWay.test(n) || reframed.test(n))).toBe(false);
  });

  it('gives way no more than twice: a story that would need a third round is the story without the pass', () => {
    // Two seeded stories one after the other, each in its own place: the second's shots on another set, after the
    // first's. The second is one the pass re-frames at no cost: no one pops in it for the pass as it is built.
    const [a, b] = [story(3, 105), story(3, 46)];
    const OTHER = 'cast/sets/set-stress-other.png';
    const args = (): Args => {
      const [x, y] = [a.args(), b.args()];
      const from = x.planned.at(-1)!.endMs;
      const after = y.planned.map((p, i) => plannedAt(x.planned.length + i, p.startMs + from, p.endMs - p.startMs, { ...RenderStageParams.parse(p.params), set: { background: OTHER, colour: '#ffffff' } }));
      return { ...x, planned: [...x.planned, ...after], surfaces: new Map([...x.surfaces!, [OTHER, y.surfaces!.get(SET)!]]), places: { rooms: new Map([[SET, false], [OTHER, false]]), vehicles: new Map([[HELI, 'helicopter']]) }, about: new Map([...x.planned, ...after].map((p) => [p.id, new Set([HELI])])) };
    };
    const [off, on] = [built(args(), 'all'), built(args(), UNGUARDED)];
    // The pass re-frames two shots of the first place and one of the second, and costs someone in the first place only.
    expect(on.notes.map((ns) => ns.some((n) => reframed.test(n)))).toEqual([true, false, false, true, true, false]);
    expect(moreThan(on.pops, off.pops)).toEqual(['GONE SH001 a2']);
    // The first place costs someone in the first build and in the build after the pass gave way once in it; the second
    // place only from the build after the pass gave way twice. So the third comparison still finds someone, in a place
    // whose one re-framing no round has given up yet, and the bound is what stops it: a third round would build a
    // fifth time.
    seen.refuseAt = (set, pass) => (set === SET ? pass === 1 || pass === 3 : pass >= 4);
    let now: ReturnType<typeof built>;
    try {
      now = built(args());
    } finally {
      seen.refuseAt = null;
    }
    // Built as ever and without the pass; with the first place's popping shot given up, then its other re-framing too;
    // and no more: the story without the pass, every shot a build had re-framed saying so.
    const note = 're-framing for the captions left out: the story would still have had someone shrink away to nothing in SH005, so none is kept in it (KI-739, KI-894)';
    expect(now.passes).toBe(4);
    expect(now.final).toEqual(off.final);
    expect(now.pops).toEqual(off.pops);
    expect(now.notes).toEqual(off.notes.map((ns, i) => ([0, 3, 4].includes(i) ? [...ns, note] : ns)));
    expect(now.notes.flat().some((n) => gaveWay.test(n) || reframed.test(n))).toBe(false);
  });

  it('never has a person pop up or shrink away whom the story without the pass does not, over seeded stories', { timeout: 240_000 }, () => {
    const count = { stories: 0, reframed: 0, popping: 0, costly: 0, played: 0, gaveWay: 0, kept: 0, once: 0, twice: 0 };
    for (const s of [...stories(3, 110, true), ...stories(4, 75, true), ...stories(1, 40, false), ...stories(11, 120, true), ...stories(12, 60, false)]) {
      const [now, on, off] = [built(s.args()), built(s.args(), UNGUARDED), built(s.args(), 'all')];
      const at = `story ${s.n} of ${now.final.length} shots`;
      count.stories++;
      // The property, by the continuity check's own POP and GONE: each as often at most as without the pass.
      expect(moreThan(now.pops, off.pops), `${at}: pops the story without the pass lacks`).toEqual([]);
      // And in every other way the story is played: the narrator away for a shot he may step aside for, or on for it.
      expect(moreThan(playsPops(now.raw, off.raw), playsPops(off.raw, now.raw)), `${at}: pops a play of the story without the pass lacks`).toEqual([]);
      // With the pass off in every shot the story is the builder's without the pass: the pass handing every shot back
      // as it came builds the same in every part.
      seen.handBack = true;
      try {
        expect(off.raw, `${at}: the pass off everywhere`).toEqual(built(s.args()).raw);
      } finally {
        seen.handBack = false;
      }
      const played = moreThan(playsPops(on.raw, off.raw), playsPops(off.raw, on.raw));
      const cost = [...moreThan(on.pops, off.pops), ...played];
      const popping = on.pops.length + playsPops(on.raw).length > 0;
      const gave = now.notes.map((ns) => ns.some((n) => gaveWay.test(n)));
      const re = on.notes.flat().some((n) => reframed.test(n));
      expect(now.notes.flat().some((n) => fellBack.test(n)), `${at}: fell back`).toBe(false);
      if (re) count.reframed++;
      if (popping) count.popping++;
      if (cost.length) count.costly++;
      if (cost.length && cost.length === played.length) count.played++;
      if (!gave.includes(true)) {
        // Nothing else moves: where the pass gives way nowhere, the story is the one with the pass in every part.
        expect(cost, `${at}: the pass costs someone and gives way nowhere`).toEqual([]);
        expect(now.raw, at).toEqual(on.raw);
      } else {
        // It gives way only where it cost someone, only in shots it had re-framed, and a shot it gave way in is not
        // re-framed.
        expect(cost.length, `${at}: gave way at no cost`).toBeGreaterThan(0);
        gave.forEach((g, i) => {
          if (!g) return;
          count.gaveWay++;
          expect(on.notes[i]!.some((n) => reframed.test(n)), `${at} shot ${i + 1}: gave way where nothing was re-framed`).toBe(true);
          expect(now.notes[i]!.some((n) => reframed.test(n)), `${at} shot ${i + 1}: gave way and re-framed`).toBe(false);
        });
        count.kept += now.notes.filter((ns) => ns.some((n) => reframed.test(n))).length;
      }
      // What it costs to build, where one build of the story is one pass over it: nothing more where the pass
      // re-framed nothing or no one pops; the story without the pass once where someone does.
      if (on.passes === 1 && off.passes === 1) {
        if (!re || !popping) {
          count.once++;
          expect(now.passes, `${at}: passes over a story the pass has nothing to answer for in`).toBe(1);
        } else if (!cost.length) {
          count.twice++;
          expect(now.passes, `${at}: passes over a story someone pops in`).toBe(2);
        }
      }
    }
    // The draw has work for the guard, and the guard does it: the four stories the first step cost a person in as
    // built, and the two it cost one in only in a play of a shot.
    expect(count.stories).toBe(405);
    expect(count.reframed).toBeGreaterThan(30);
    expect(count.popping).toBeGreaterThan(30);
    expect(count.costly).toBeGreaterThanOrEqual(6);
    expect(count.played).toBeGreaterThanOrEqual(2);
    expect(count.gaveWay).toBeGreaterThanOrEqual(6);
    expect(count.kept).toBeGreaterThanOrEqual(1);
    expect(count.once).toBeGreaterThan(150);
    expect(count.twice).toBeGreaterThan(5);
  });
});
