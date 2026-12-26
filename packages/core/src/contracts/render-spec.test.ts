import { describe, expect, it } from 'vitest';
import {
  CARTOON_RENDER_STYLE,
  CONNECTIVE_BOUNDARY,
  decodeMouthLevels,
  DEFAULT_RENDER_STYLE,
  encodeMouthLevels,
  MOUTH_LEVEL,
  presenterMascotFilesIn,
  RENDER_SPEC_VERSION,
  RenderAsset,
  RenderScene,
  RenderSpec,
  RenderStageParams,
  RenderStylePack,
  stageIssues,
} from './render-spec.ts';
import * as parts from './render-parts.ts';
import * as renderSpec from './render-spec.ts';

type SceneInput = Record<string, unknown>;

const motion = (id: string, startMs: number, endMs: number, extra: SceneInput = {}): SceneInput => ({
  id,
  shotKey: null,
  startMs,
  endMs,
  transitionIn: 'cut',
  transitionOut: 'cut',
  template: 'motion',
  params: { kind: 'title', text: 'A title' },
  ...extra,
});

const spec = (scenes: SceneInput[], extra: Record<string, unknown> = {}) => ({
  version: RENDER_SPEC_VERSION,
  fps: 30,
  width: 1920,
  height: 1080,
  durationMs: 6000,
  transitionMs: 400,
  style: DEFAULT_RENDER_STYLE,
  scenes,
  ...extra,
});

const issues = (input: unknown) => {
  const r = RenderSpec.safeParse(input);
  return r.success ? [] : r.error.issues.map((i) => i.message);
};

describe('RenderSpec', () => {
  it('accepts a spec with every template', () => {
    const scenes: SceneInput[] = [
      {
        ...motion('painted', 0, 1000, { shotKey: 'SH001', transitionOut: 'fade' }),
        template: 'painted',
        params: {
          image: 'art/a.png',
          depth: 'https://cdn.example.com/a-depth.png',
          camera: { from: { x: -0.02, y: 0, zoom: 1.05 }, to: { x: 0.02, y: 0, zoom: 1.12 }, focus: 0.35, easing: 'inOut' },
          effects: [{ kind: 'candle', intensity: 0.7, position: { x: 0.5, y: 0.4 } }, { kind: 'fog', intensity: 0.3 }],
          label: 'Illustration',
        },
      },
      { ...motion('map', 800, 2000, { transitionIn: 'fade' }), template: 'map', params: { places: [{ name: 'A', x: 0.4, y: 0.4, focus: true }], note: 'Schematic' } },
      { ...motion('doc', 2000, 3000), template: 'document', params: { label: 'Illustration', text: ['Sold — one bulb'] } },
      {
        ...motion('chart', 3000, 4000),
        template: 'chart',
        params: { kind: 'line', title: 'Price', series: { label: 'Bulb', points: [{ x: '1634', y: 1 }, { x: '1637', y: 9 }] }, illustrative: true, label: 'Illustrative shape, not data' },
      },
      { ...motion('timeline', 4000, 5000), template: 'timeline', params: { events: [{ date: '1636', label: 'Boom' }] } },
      motion('motion', 5000, 5500, { transitionIn: 'dip', params: { kind: 'kinetic', text: 'worth more than a house' } }),
      { ...motion('stage', 5500, 6000), template: 'stage', params: stageParams() },
    ];
    const captions = { style: 'subtitle', words: [{ text: 'Hello', startMs: 0, endMs: 300 }, { text: 'world.', startMs: 300, endMs: 700 }] };
    expect(issues(spec(scenes, { captions, audio: { narration: 'narration.mp3' } }))).toEqual([]);
  });

  it('accepts portrait and small 16:9 sizes, rejects other shapes', () => {
    expect(issues(spec([motion('a', 0, 6000)], { width: 1080, height: 1920 }))).toEqual([]);
    expect(issues(spec([motion('a', 0, 6000)], { width: 640, height: 360 }))).toEqual([]);
    expect(issues(spec([motion('a', 0, 6000)], { width: 1920, height: 1200 }))[0]).toMatch(/16:9/);
  });

  it('requires the scenes to cover the whole video in order', () => {
    expect(issues(spec([motion('a', 100, 6000)]))).toContain('The first scene starts at 0');
    expect(issues(spec([motion('a', 0, 5000)]))).toContain('The last scene ends at durationMs');
    expect(issues(spec([motion('a', 0, 2000), motion('b', 2500, 6000)]))[0]).toMatch(/Gap of 500 ms/);
    expect(issues(spec([motion('a', 0, 3000), motion('b', 0, 6000)]))[0]).toMatch(/out of order/);
    expect(issues(spec([motion('a', 0, 3000), motion('a', 3000, 6000)]))[0]).toMatch(/Duplicate/);
    expect(issues(spec([motion('a', 0, 100), motion('b', 100, 6000)]))[0]).toMatch(/at least 200 ms/);
  });

  it('allows overlap only for a cross-fade of sensible length', () => {
    const fadeOut = { transitionOut: 'fade' };
    const fadeIn = { transitionIn: 'fade' };
    expect(issues(spec([motion('a', 0, 3400, fadeOut), motion('b', 3000, 6000, fadeIn)]))).toEqual([]);
    expect(issues(spec([motion('a', 0, 3400), motion('b', 3000, 6000, fadeIn)]))[0]).toMatch(/without a cross-fade/);
    expect(issues(spec([motion('a', 0, 3400, { transitionOut: 'dip' }), motion('b', 3000, 6000, fadeIn)]))[0]).toMatch(/without a cross-fade/);
    expect(issues(spec([motion('a', 0, 1000, fadeOut), motion('b', 500, 6000, fadeIn)]))[0]).toMatch(/too long/);
    // Three scenes on screen at once: the half-scene rule already rules it out.
    const three = [motion('a', 0, 2000, fadeOut), motion('b', 1900, 2300, { ...fadeIn, ...fadeOut }), motion('c', 1990, 6000, fadeIn)];
    expect(issues(spec(three)).length).toBeGreaterThan(0);
  });

  it('checks caption words against the timeline', () => {
    const words = [
      { text: 'b', startMs: 500, endMs: 400 },
      { text: 'a', startMs: 100, endMs: 7000 },
    ];
    expect(issues(spec([motion('a', 0, 6000)], { captions: { style: 'shorts', words } }))).toEqual([
      'A word ends before it starts',
      'The word ends after the video',
      'Words are out of order',
    ]);
  });

  it('keeps data honest: a data chart cites a source, a document has content', () => {
    const chart = (illustrative: boolean, extra: Record<string, string> = {}) => ({
      ...motion('c', 0, 1000),
      template: 'chart',
      params: { kind: 'bar', title: 'T', series: { label: 'S', points: [{ x: 'a', y: 1 }, { x: 'b', y: 2 }] }, illustrative, ...extra },
    });
    expect(RenderScene.safeParse(chart(true, { label: 'Illustrative shape, not data' })).success).toBe(true);
    expect(RenderScene.safeParse(chart(true)).success).toBe(false);
    expect(RenderScene.safeParse(chart(false, { sourceNote: 'Source: Posthumus 1929' })).success).toBe(true);
    expect(RenderScene.safeParse(chart(false)).success).toBe(false);
    expect(RenderScene.safeParse({ ...motion('d', 0, 1000), template: 'document', params: { label: 'Illustration' } }).success).toBe(false);
  });

  it('bounds the parallax amplitude', () => {
    const painted = (x: number) => ({
      ...motion('p', 0, 1000),
      template: 'painted',
      params: { image: 'a.png', depth: 'a-depth.png', camera: { from: { x, y: 0, zoom: 1 }, to: { x: 0, y: 0, zoom: 1.1 }, focus: 0.3, easing: 'linear' }, effects: [] },
    });
    expect(RenderScene.safeParse(painted(0.035)).success).toBe(true);
    expect(RenderScene.safeParse(painted(0.05)).success).toBe(false);
  });
});

const stageParams = (extra: Record<string, unknown> = {}) => ({
  set: { background: 'toon/bg-tavern.png', colour: '#f2d9a6', pattern: 'none' },
  actors: [
    {
      id: 'merchant',
      poses: [{ atMs: 0, sprite: 'toon/m1.png' }, { atMs: 300, sprite: 'toon/m1-point.png' }],
      x: 0.3,
      y: 0.93,
      height: 0.52,
      enter: { atMs: 0, from: 'left' },
      exit: { atMs: 450, to: 'right' },
      flip: true,
      hops: [200],
      talk: [[100, 250], [300, 400]],
      zIndex: 1,
      label: 'A merchant',
    },
  ],
  props: [
    { id: 'bulb', sprite: 'toon/bulb.png', height: 0.25, keys: [{ atMs: 0, x: 0.5, y: -0.2, rotation: -40 }, { atMs: 400, x: 0.5, y: 0.65 }], arc: 0, landing: 'bounce', zIndex: 2, attachTo: 'plank' },
  ],
  pops: [{ atMs: 100, untilMs: 400, x: 0.7, y: 0.3, text: '?!', size: 110, colour: '#ffd447', rotation: -8 }],
  shapes: [
    { id: 'plank', kind: 'rect', x: 0.5, y: 0.76, w: 0.68, h: 0.03, fill: '#8a5a2b', atMs: 100, rotationKeys: [{ atMs: 300, rotation: -9, ease: 'snap' }], zIndex: 0 },
    { id: 'thought', kind: 'bubble', x: 0.75, y: 0.25, w: 0.24, h: 0.33, fill: '#ffffff', tail: { x: 0.6, y: 0.5 }, atMs: 0, rotationKeys: [], zIndex: 3 },
  ],
  camera: { keys: [{ atMs: 0, zoom: 1, x: 0, y: 0, ease: 'snap' }, { atMs: 300, zoom: 1.25, x: 0.1, y: -0.05, ease: 'smooth' }] },
  effects: [{ kind: 'snow', intensity: 0.5, variant: 'cartoon' }],
  ...extra,
});

describe('stage template', () => {
  const stage = (params: unknown, endMs = 500) => ({ ...motion('s', 0, endMs), template: 'stage', params });
  const sceneIssues = (params: unknown, endMs?: number) => {
    const r = RenderScene.safeParse(stage(params, endMs));
    return r.success ? [] : r.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`);
  };

  it('accepts a full choreography, a bare set and the cartoon look', () => {
    expect(sceneIssues(stageParams())).toEqual([]);
    expect(sceneIssues({ set: { colour: '#f6e3b4', pattern: 'sunburst' }, actors: [], props: [], pops: [], shapes: [], camera: { keys: [{ atMs: 0, zoom: 1, x: 0, y: 0, ease: 'snap' }] }, effects: [] })).toEqual([]);
    expect(issues(spec([{ ...stage(stageParams(), 6000) }], { style: CARTOON_RENDER_STYLE, captions: { style: 'bold', words: [{ text: 'Hi', startMs: 0, endMs: 200 }] } }))).toEqual([]);
  });

  it('takes a piece of the set as a prop that casts no shadow (CUT-3)', () => {
    // a counter's front cut from the set, drawn over the cashier behind it
    const piece = { id: 'counter', sprite: 'cast/props/food-counter-front.png', height: 0.34, keys: [{ atMs: 0, x: 0.5, y: 0.48 }], arc: 0, zIndex: 11, piece: true };
    expect(sceneIssues(stageParams({ props: [piece] }))).toEqual([]);
    expect(RenderStageParams.parse(stageParams({ props: [piece] })).props[0]!.piece).toBe(true);
    expect(RenderStageParams.parse(stageParams()).props[0]!.piece).toBeUndefined();
  });

  it('takes a pose drawn on a seat, and says nothing of one that is not marked (KI-983)', () => {
    const [actor] = stageParams().actors;
    const seated = stageParams({ actors: [{ ...actor, poses: [{ atMs: 0, sprite: 'toon/m1-sit.png', seated: true }, { atMs: 300, sprite: 'toon/m1.png' }] }] });
    expect(sceneIssues(seated)).toEqual([]);
    expect(RenderStageParams.parse(seated).actors[0]!.poses.map((x) => x.seated)).toEqual([true, undefined]);
    // A scene staged before the mark is read as it was written: no field is added to it.
    expect(RenderStageParams.parse(stageParams()).actors[0]!.poses.every((x) => !('seated' in x))).toBe(true);
  });

  it('keeps every time inside the scene', () => {
    expect(sceneIssues(stageParams(), 420)).toEqual([
      "params.actors.0.exit.atMs: 450 ms is after the scene's end (420 ms)",
    ]);
    const late = stageParams({ pops: [{ atMs: 100, untilMs: 900, x: 0.5, y: 0.5, text: '!', size: 100, colour: '#ffffff', rotation: 0 }] });
    expect(sceneIssues(late)).toEqual(["params.pops.0.untilMs: 900 ms is after the scene's end (500 ms)"]);
    const params = RenderStageParams.parse(stageParams());
    expect(stageIssues(params, 500)).toEqual([]);
    expect(stageIssues(params, 350).map((i) => i.path.join('.'))).toEqual(['actors.0.exit.atMs', 'actors.0.talk.1', 'props.0.keys.1.atMs', 'pops.0.untilMs']);
  });

  it('takes a walk across the floor that starts once they are on and ends before they go off (KI-844)', () => {
    const base = stageParams();
    const actor = base.actors[0]!;
    const walking = (walk: unknown, extra: Record<string, unknown> = {}) => stageParams({ actors: [{ ...actor, enter: { atMs: 0, from: 'here' }, ...extra, walk }] });
    expect(sceneIssues(walking({ atMs: 50, ms: 300, from: 0.7 }))).toEqual([]);
    expect(RenderStageParams.parse(walking({ atMs: 50, ms: 300, from: 0.7 })).actors[0]!.walk).toEqual({ atMs: 50, ms: 300, from: 0.7 });
    expect(RenderStageParams.parse(stageParams()).actors[0]!.walk).toBeUndefined();
    expect(sceneIssues(walking({ atMs: 50, ms: 300, from: 0.7 }, { enter: { atMs: 100, from: 'here' } }))).toEqual(['params.actors.0.walk.atMs: The actor walks across before it enters']);
    expect(sceneIssues(walking({ atMs: 300, ms: 300, from: 0.7 }), 1000)).toEqual(['params.actors.0.walk.ms: The actor is still walking across when it exits']);
    // It ends inside the scene, and is a share of the frame's width with some time to it.
    expect(stageIssues(RenderStageParams.parse(walking({ atMs: 100, ms: 300, from: 0.7 }, { exit: undefined })), 350).map((i) => i.path.join('.'))).toContain('actors.0.walk.ms');
    expect(RenderStageParams.safeParse(walking({ atMs: 50, ms: 0, from: 0.7 })).success).toBe(false);
    expect(RenderStageParams.safeParse(walking({ atMs: 50, ms: 300, from: 1.4 })).success).toBe(false);
  });

  it('checks order, ids, references and ranges', () => {
    const base = stageParams();
    const actor = base.actors[0]!;
    const bad = stageParams({
      actors: [
        { ...actor, poses: [{ atMs: 200, sprite: 'a.png' }, { atMs: 100, sprite: 'b.png' }], talk: [[300, 200]], exit: { atMs: 0, to: 'none' } },
        { ...actor, id: 'bulb', hops: [300, 100] },
      ],
      props: [{ ...base.props[0]!, attachTo: 'nothing', keys: [{ atMs: 100, x: 0, y: 0 }, { atMs: 100, x: 1, y: 1 }] }],
      shapes: [{ ...base.shapes[0]!, kind: 'rect', tail: { x: 0, y: 0 }, untilMs: 50 }],
      pops: [{ ...base.pops[0]!, untilMs: 50 }],
    });
    expect(sceneIssues(bad)).toEqual([
      'params.actors.0.poses: Poses are out of time order',
      'params.actors.0.talk.0: A talk range ends before it starts',
      'params.actors.0.exit.atMs: The actor exits before it enters',
      'params.actors.1.hops: Hops are out of time order',
      'params.props.0.id: Duplicate stage id "bulb"',
      'params.props.0.keys: Prop keys are out of time order',
      'params.shapes.0.untilMs: The shape is gone before it appears',
      'params.shapes.0.tail: Only a bubble has a tail',
      'params.props.0.attachTo: No shape "nothing" to attach to',
      'params.pops.0.untilMs: The pop is gone before it appears',
    ]);
  });

  it('takes the times an actor turns round, in order and inside the scene (KI-740)', () => {
    const actor = stageParams().actors[0]!;
    const turning = (turns: number[], endMs?: number) => sceneIssues(stageParams({ actors: [{ ...actor, turns }] }), endMs);
    expect(turning([100, 300])).toEqual([]);
    expect(RenderStageParams.parse(stageParams({ actors: [{ ...actor, turns: [100] }] })).actors[0]!.turns).toEqual([100]);
    expect(RenderStageParams.parse(stageParams()).actors[0]!.turns).toBeUndefined();
    expect(turning([300, 100])).toEqual(['params.actors.0.turns: Turns are out of time order or at one time']);
    expect(turning([200, 200])).toEqual(['params.actors.0.turns: Turns are out of time order or at one time']);
    expect(turning([100, 480], 450)).toEqual(["params.actors.0.turns.1: 480 ms is after the scene's end (450 ms)"]);
  });

  it('takes a prop that flies: its turns in order and inside the scene, and how it is drawn in the air (KI-802)', () => {
    const prop = { id: 'heli', sprite: 'toon/heli.png', height: 0.3, keys: [{ atMs: 0, x: -0.2, y: 0.1, scale: 0.5 }, { atMs: 400, x: 1.2, y: 0.1, scale: 0.5 }], arc: 0, zIndex: 2, placement: 'flies' };
    const flying = (extra: Record<string, unknown>, endMs?: number) => sceneIssues(stageParams({ props: [{ ...prop, ...extra }] }), endMs);
    expect(flying({})).toEqual([]);
    expect(flying({ flip: true, turns: [100, 300], flight: { bob: 0.03, groundY: 0.7, phase: 600 } })).toEqual([]);
    const parsed = RenderStageParams.parse(stageParams({ props: [{ ...prop, turns: [100], flight: { bob: 0.03, phase: 600 } }] })).props[0]!;
    expect(parsed).toMatchObject({ placement: 'flies', turns: [100], flight: { bob: 0.03, phase: 600 } });
    expect(RenderStageParams.parse(stageParams({ props: [prop] })).props[0]!.turns).toBeUndefined();
    expect(flying({ turns: [300, 100] })).toEqual(['params.props.0.turns: Turns are out of time order or at one time']);
    expect(flying({ turns: [200, 200] })).toEqual(['params.props.0.turns: Turns are out of time order or at one time']);
    expect(flying({ turns: [100, 480] }, 450)).toEqual(["params.props.0.turns.1: 480 ms is after the scene's end (450 ms)"]);
    // Its rise and fall is a small share of its height; its place in the swing is a time, never negative, and not without the swing.
    expect(flying({ flight: { bob: 0.3 } })).toHaveLength(1);
    expect(flying({ flight: { bob: 0.03, phase: -1 } })).toHaveLength(1);
    expect(flying({ flight: { bob: 0.03, phase: 600_001 } })).toHaveLength(1);
    expect(flying({ flight: { phase: 100 } })).toHaveLength(1);
  });

  it('bounds positions, sizes and the camera', () => {
    const actor = stageParams().actors[0]!;
    expect(sceneIssues(stageParams({ actors: [{ ...actor, x: 1.2 }] }))).toHaveLength(1);
    expect(sceneIssues(stageParams({ actors: [{ ...actor, height: 0.01 }] }))).toHaveLength(1);
    expect(sceneIssues(stageParams({ pops: [{ atMs: 0, x: 0.5, y: 0.5, text: '!', size: 900, colour: '#fff', rotation: 0 }] })).length).toBeGreaterThan(0);
    const cam = (zoom: number, x: number) => stageParams({ camera: { keys: [{ atMs: 0, zoom, x, y: 0, ease: 'snap' }] } });
    expect(sceneIssues(cam(1.25, 0.1))).toEqual([]);
    expect(sceneIssues(cam(1, 0.05))[0]).toMatch(/at most 0\.000 off centre/);
    expect(sceneIssues(cam(2, 0.3))[0]).toMatch(/at most 0\.250 off centre/);
    expect(sceneIssues(cam(2.5, 0))).toHaveLength(1);
  });
});

describe('spec version', () => {
  it('reads version 1 specs and upgrades them; refuses unknown versions', () => {
    const v1 = RenderSpec.parse(spec([motion('a', 0, 6000)], { version: 1 }));
    expect(v1.version).toBe(RENDER_SPEC_VERSION);
    expect(RENDER_SPEC_VERSION).toBe(2);
    expect(RenderSpec.safeParse(spec([motion('a', 0, 6000)], { version: 3 })).success).toBe(false);
  });
});

describe('presenter and clip scenes', () => {
  const levels = encodeMouthLevels([3, 3, 0, 1, 2, 2, 1, 0, 3]);
  const presenter = (params: Record<string, unknown> = {}, startMs = 0, endMs = 6000): SceneInput => ({
    ...motion('presenter', startMs, endMs),
    template: 'presenter',
    params: {
      backdrop: { image: 'sets/studio.png', darken: 0.2, blurPx: 0 },
      placement: 'left',
      scale: 0.9,
      mascot: presenterMascotFilesIn('mascot'),
      track: [
        { fromMs: 0, expression: 'default', pose: 'presenting' },
        { fromMs: 2500, expression: 'thinking', pose: 'reading_question' },
      ],
      mouth: { fps: 30, levels },
      lowerThird: { kicker: 'SAY WHAT?', title: 'That Actually Happened.', fromMs: 500, toMs: 4500 },
      ...params,
    },
  });
  const clip = (params: Record<string, unknown> = {}, startMs = 0, endMs = 6000): SceneInput => ({
    ...motion('clip', startMs, endMs),
    template: 'clip',
    params: { video: 'clips/s1.mp4', inMs: 12_000, outMs: 18_000, lowerThird: { kicker: 'COMING UP', title: 'The lost train' }, vignette: 0.4, ...params },
  });

  it('takes a presenter who blinks, and adds nothing to one who does not (KI-983)', () => {
    expect(issues(spec([presenter({ blink: true })]))).toEqual([]);
    expect(issues(spec([presenter({ blink: false })])).length).toBe(1);
    const parsed = RenderSpec.parse(spec([presenter()])).scenes[0]!;
    expect('blink' in (parsed as { params: object }).params).toBe(false);
  });

  it('accepts a presenter with every option and a clip, with the connective boundary', () => {
    expect(issues(spec([presenter({ sting: 'logo-in', logo: 'logo/outlined/logo_horizontal.svg' })], { boundary: CONNECTIVE_BOUNDARY }))).toEqual([]);
    expect(issues(spec([clip()]))).toEqual([]);
    const parsed = RenderSpec.parse(spec([clip({}, 0, 3000), { ...presenter({ track: [{ fromMs: 0, expression: 'neutral', pose: 'front' }], lowerThird: undefined }, 3000, 6000) }]));
    expect(parsed.scenes.map((s) => s.template)).toEqual(['clip', 'presenter']);
  });

  it('lays the mascot files out as the brand folder does', () => {
    const files = presenterMascotFilesIn('brand/say-what/mascot/');
    expect(files.master).toBe('brand/say-what/mascot/mascot_front.svg');
    expect(files.heads.investigating).toBe('brand/say-what/mascot/heads/head_investigating.svg');
    expect(files.poses.reading_question).toBe('brand/say-what/mascot/poses/pose_reading_question.svg');
    expect(files.mouths.skeptical_half).toBe('brand/say-what/mascot/mouths/skeptical_half.svg');
    expect(Object.keys(files.mouths)).toHaveLength(18);
    // A set with a file missing is refused.
    const { thinking: _, ...heads } = files.heads;
    expect(issues(spec([presenter({ mascot: { ...files, heads } })])).length).toBeGreaterThan(0);
  });

  it('checks the track, the lower third, the sting and the mouth levels', () => {
    expect(issues(spec([presenter({ track: [{ fromMs: 2000, expression: 'default', pose: 'presenting' }, { fromMs: 1000, expression: 'excited', pose: 'shrug_laugh' }] })]))).toEqual(['Beats are out of time order']);
    expect(issues(spec([presenter({ track: [{ fromMs: 0, expression: 'grumpy', pose: 'presenting' }] })])).length).toBe(1);
    expect(issues(spec([presenter({ lowerThird: { kicker: 'A', title: 'B', fromMs: 1000, toMs: 1500 } })]))).toEqual(['A lower third is on screen at least 1000 ms']);
    expect(issues(spec([presenter({ lowerThird: { kicker: 'A', title: 'B', fromMs: 1000, toMs: 7000 } })]))).toEqual(["7000 ms is after the scene's end (6000 ms)"]);
    expect(issues(spec([presenter({ track: [{ fromMs: 0, expression: 'default', pose: 'presenting' }, { fromMs: 6500, expression: 'excited', pose: 'presenting' }] })]))).toEqual([
      "6500 ms is after the scene's end (6000 ms)",
    ]);
    expect(issues(spec([presenter({ sting: 'logo-out' })]))).toEqual(['A sting needs the logo']);
    expect(issues(spec([presenter({ mouth: { fps: 30, levels: 'not base64!' } })]))).toEqual(['mouth levels are not standard padded base64']);
    expect(issues(spec([presenter({ mouth: { fps: 30, levels: encodeMouthLevels([0, 1, 4]) } })]))).toEqual(['Frame 2 has mouth level 4 (0 closed, 1 half, 2 open, 3 rest)']);
    expect(issues(spec([presenter({ mouth: { fps: 25, levels } })])).length).toBe(1);
    expect(issues(spec([presenter({ backdrop: { image: 'a.png', darken: 0.7, blurPx: 0 } })])).length).toBe(1);
    expect(issues(spec([presenter({ scale: 0.4 })])).length).toBe(1);
  });

  it('refuses a clip shorter than its scene and a boundary longer than the video', () => {
    expect(issues(spec([clip({ inMs: 1000, outMs: 6980 })]))).toEqual([]);
    expect(issues(spec([clip({ inMs: 1000, outMs: 6500 })]))).toEqual(['The clip is 500 ms shorter than its scene (it would freeze)']);
    expect(issues(spec([clip({ inMs: 5000, outMs: 5000 })]))).toContain('The clip ends before it starts');
    expect(issues(spec([clip()], { boundary: { fadeInMs: 4000, dipOutMs: 2000 } })).length).toBeGreaterThan(0);
    expect(issues(spec([motion('a', 0, 6000)], { boundary: { fadeInMs: 1000, dipOutMs: 1000 } }))).toEqual([]);
    expect(issues(spec([motion('a', 0, 400)], { durationMs: 400, boundary: { fadeInMs: 200, dipOutMs: 267 } }))).toEqual(['The boundary fades are longer than the video']);
  });
});

describe('the narrator (SW-024)', () => {
  const levels = encodeMouthLevels([3, 3, 0, 1, 2, 2, 1, 0, 3]);
  const window = (fromMs: number, toMs: number, extra: Record<string, unknown> = {}) => ({ fromMs, toMs, halo: false, enter: 'slide', exit: 'slide', ...extra });
  const narrator = (windows = [window(0, 2500, { enter: 'cut' }), window(4000, 6000, { halo: true, exit: 'cut' })]) => ({
    files: presenterMascotFilesIn('mascot'),
    height: 0.42,
    windows,
    track: [
      { fromMs: 0, expression: 'default', pose: 'presenting' },
      { fromMs: 4000, expression: 'shocked', pose: 'shocked' },
    ],
    mouth: { levels },
  });
  // A story as stored before the narrator: a stage scene, a map, captions, the narration, and (a member's) boundary.
  const story = (extra: Record<string, unknown> = {}) =>
    spec(
      [
        { ...motion('stage', 0, 3200, { shotKey: 'SH001', transitionOut: 'fade' }), template: 'stage', params: stageParams() },
        { ...motion('map', 2800, 6000, { shotKey: 'SH002', transitionIn: 'fade' }), template: 'map', params: { places: [{ name: 'A', x: 0.4, y: 0.4, focus: true }], note: 'Schematic' } },
      ],
      { captions: { style: 'bold', words: [{ text: 'Hello', startMs: 0, endMs: 300 }] }, audio: { narration: 'narration.m4a' }, boundary: { fadeInMs: 400, dipOutMs: 400 }, ...extra },
    );
  const paths = (input: unknown) => {
    const r = RenderSpec.safeParse(input);
    return r.success ? [] : r.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`);
  };

  it('a stored spec without it parses byte-identical, with no narrator key, still version 2', () => {
    const stored = JSON.stringify(RenderSpec.parse(story()));
    const again = RenderSpec.parse(JSON.parse(stored));
    expect(JSON.stringify(again)).toBe(stored);
    expect(again).not.toHaveProperty('narrator');
    expect(RENDER_SPEC_VERSION).toBe(2);
    // A version 1 spec is upgraded as before, and gains no narrator either.
    expect(RenderSpec.parse(spec([motion('a', 0, 6000)], { version: 1 }))).not.toHaveProperty('narrator');
  });

  it('a spec with one round-trips: it parses, reads back byte-identical, and the narrator comes last', () => {
    const parsed = RenderSpec.parse(story({ narrator: narrator() }));
    expect(parsed.narrator).toEqual(narrator());
    const stored = JSON.stringify(parsed);
    expect(JSON.stringify(RenderSpec.parse(JSON.parse(stored)))).toBe(stored);
    expect(Object.keys(parsed).at(-1)).toBe('narrator');
    // Without windows he never shows; the spec is still valid.
    expect(paths(story({ narrator: narrator([]) }))).toEqual([]);
  });

  it('refines its windows: in order, apart, and inside the video', () => {
    expect(paths(story({ narrator: narrator([window(0, 6000)]) }))).toEqual([]);
    expect(paths(story({ narrator: narrator([window(0, 6500)]) }))).toEqual(["narrator.windows.0.toMs: 6500 ms is after the video's end (6000 ms)"]);
    expect(paths(story({ narrator: narrator([window(0, 3000), window(2500, 5000)]) }))).toEqual(['narrator.windows.1.fromMs: Narrator windows overlap or are out of order']);
    expect(paths(story({ narrator: narrator([window(3000, 5000), window(0, 2000)]) }))).toEqual(['narrator.windows.1.fromMs: Narrator windows overlap or are out of order']);
    expect(paths(story({ narrator: narrator([window(3000, 3000)]) }))).toEqual(['narrator.windows.0.toMs: A narrator window ends before it starts']);
    expect(paths(story({ narrator: { ...narrator(), height: 0.6 } })).length).toBe(1);
  });
});

describe('mouth levels', () => {
  it('round-trip through base64, one byte per frame', () => {
    for (const n of [0, 1, 2, 3, 4, 5, 300]) {
      const levels = Array.from({ length: n }, (_, i) => (i * 7) % 4);
      const encoded = encodeMouthLevels(levels);
      expect(encoded).toMatch(/^[A-Za-z0-9+/]*={0,2}$/);
      expect(encoded.length % 4).toBe(0);
      expect([...decodeMouthLevels(encoded)]).toEqual(levels);
    }
    // Standard base64 of the bytes (what any base64 encoder gives).
    expect(encodeMouthLevels([0, 1, 2, 3])).toBe('AAECAw==');
    expect([...decodeMouthLevels('AAECAw==')]).toEqual([0, 1, 2, 3]);
    expect(MOUTH_LEVEL).toEqual({ closed: 0, half: 1, open: 2, rest: 3 });
    expect(() => decodeMouthLevels('AAE')).toThrow(/base64/);
  });
});

describe('render-parts.ts', () => {
  it('is re-exported whole from render-spec.ts (Ms aside), the same bindings, so every import of them reads as before', () => {
    const moved = Object.keys(parts).filter((k) => k !== 'Ms');
    expect(moved.length).toBeGreaterThan(10);
    for (const k of moved) expect((renderSpec as Record<string, unknown>)[k], k).toBe((parts as Record<string, unknown>)[k]);
    expect(renderSpec).not.toHaveProperty('Ms');
  });
});

describe('RenderAsset', () => {
  it('takes URLs and relative public paths only', () => {
    for (const ok of ['art/a.png', 'a.png', 'https://x.example/a.png', 'http://localhost:3000/a.png']) expect(RenderAsset.safeParse(ok).success).toBe(true);
    for (const bad of ['/etc/passwd', '../a.png', 'art/../../a.png', 'file:///a.png', 'data:image/png;base64,AAA', '']) {
      expect(RenderAsset.safeParse(bad).success).toBe(false);
    }
  });
});

describe("a style pack's stage motion", () => {
  it("is absent from the shipped packs and every stored spec (the cut-out cartoon's acting), and only cartoon or calm", () => {
    expect(CARTOON_RENDER_STYLE).not.toHaveProperty('motion');
    expect(DEFAULT_RENDER_STYLE).not.toHaveProperty('motion');
    expect(RenderStylePack.parse(CARTOON_RENDER_STYLE)).not.toHaveProperty('motion');
    expect(RenderStylePack.parse({ ...CARTOON_RENDER_STYLE, motion: 'calm' }).motion).toBe('calm');
    expect(RenderStylePack.parse({ ...CARTOON_RENDER_STYLE, motion: 'cartoon' }).motion).toBe('cartoon');
    expect(RenderStylePack.safeParse({ ...CARTOON_RENDER_STYLE, motion: 'bouncy' }).success).toBe(false);
  });
});

describe('the Short layout (docs/design/SHORTS.md)', () => {
  const portrait = (extra: Record<string, unknown> = {}) => spec([motion('a', 0, 6000)], { width: 1080, height: 1920, ...extra });
  const words = [
    { text: 'Fifteen', startMs: 0, endMs: 300 },
    { text: 'a', startMs: 300, endMs: 400 },
    { text: 'day?', startMs: 400, endMs: 800 },
  ];

  it('accepts the Short layout on a portrait frame, and a spec without one is unchanged', () => {
    expect(issues(portrait({ layout: renderSpec.SHORTS_LAYOUT }))).toEqual([]);
    const plain = RenderSpec.parse(spec([motion('a', 0, 6000)]));
    expect('layout' in plain).toBe(false);
  });

  it('refuses it on a landscape frame, and boxes outside the safe box or the frame', () => {
    expect(issues(spec([motion('a', 0, 6000)], { layout: renderSpec.SHORTS_LAYOUT }))).toEqual(['A Short layout needs a portrait (9:16) frame', 'The safe box is outside the frame']);
    const L = renderSpec.SHORTS_LAYOUT;
    expect(issues(portrait({ layout: { ...L, captions: { x0: 0, y0: 800, x1: 888, y1: 1000 } } }))).toEqual(['The captions band is outside the safe box']);
    expect(issues(portrait({ layout: { ...L, narrator: { face: { x0: 48, y0: 1090, x1: 360, y1: 1400 } } } }))).toEqual(["The narrator's face box is outside the safe box"]);
    expect(issues(portrait({ layout: { ...L, safe: { x0: 48, y0: 288, x1: 1200, y1: 1248 } } }))).toEqual(['The safe box is outside the frame']);
    expect(issues(portrait({ layout: { ...L, safe: { x0: 500, y0: 288, x1: 400, y1: 1248 } } }))).toContain('An empty box');
  });

  it("refuses the narrator's modes in a portrait layout (KI-536)", () => {
    const narrator = {
      files: presenterMascotFilesIn('mascot'),
      height: 0.42,
      windows: [{ fromMs: 0, toMs: 6000, halo: false, enter: 'cut', exit: 'cut' }],
      track: [{ fromMs: 0, expression: 'default', pose: 'front' }],
      mouth: { levels: encodeMouthLevels(new Uint8Array(180)) },
    };
    expect(issues(portrait({ layout: renderSpec.SHORTS_LAYOUT, narrator }))).toEqual([]);
    expect(issues(portrait({ layout: renderSpec.SHORTS_LAYOUT, narrator: { ...narrator, modes: { moments: [] } } }))).toEqual(["The narrator's modes are the 16:9 frame's: a portrait layout has none"]);
  });

  it("the hook cue names the captions' first words and its emphasis inside them", () => {
    expect(issues(portrait({ captions: { style: 'shorts', words, hookCue: { wordCount: 3, emphasis: [0, 2] } } }))).toEqual([]);
    expect(issues(portrait({ captions: { style: 'shorts', words, hookCue: { wordCount: 4, emphasis: [] } } }))).toEqual(['The hook cue has more words than the captions']);
    expect(issues(portrait({ captions: { style: 'shorts', words, hookCue: { wordCount: 2, emphasis: [2] } } }))).toEqual(['An emphasised word is outside the hook cue']);
  });

  it("a stage set's band and extension are optional and bounded", () => {
    const set = (extra: Record<string, unknown>) => renderSpec.StageSet.safeParse({ colour: '#f6e3b4', ...extra }).success;
    expect(set({})).toBe(true);
    expect(set({ band: { x: -420, y: 120, scale: 0.95 }, extend: { colour: '#8a7a66', kerb: '#3b2f25' } })).toBe(true);
    expect(set({ band: { x: 10, y: 120, scale: 0.95 } })).toBe(false);
    expect(set({ band: { x: -420, y: 120, scale: 2 } })).toBe(false);
    expect(set({ extend: { colour: 'brown', kerb: '#3b2f25' } })).toBe(false);
  });

  it("a stage set's floor is an optional name that survives a parse (KI-781)", () => {
    const parsed = renderSpec.StageSet.safeParse({ colour: '#f6e3b4', floor: 'the basement with the vault door' });
    expect(parsed.success && parsed.data.floor).toBe('the basement with the vault door');
    expect(renderSpec.StageSet.safeParse({ colour: '#f6e3b4', floor: '' }).success).toBe(false);
    expect(renderSpec.StageSet.safeParse({ colour: '#f6e3b4', floor: 'x'.repeat(81) }).success).toBe(false);
  });

  it("the camera may look past the picture's foot only as far as the set carries it down, and only down (KI-783)", () => {
    expect(renderSpec.cameraRoomOf(2)).toEqual({ room: 0.25, down: 0.25 });
    expect(renderSpec.cameraRoomOf(2, { foot: 0.1 })).toEqual({ room: 0.25, down: 0.35 });
    expect(renderSpec.cameraRoomOf(1, { foot: 0.1 })).toEqual({ room: 0, down: 0.1 });
    expect(renderSpec.StageSet.safeParse({ colour: '#ffffff', foot: 0.1 }).success).toBe(true);
    expect(renderSpec.StageSet.safeParse({ colour: '#ffffff', foot: 0.21 }).success).toBe(false);
    expect(renderSpec.StageSet.safeParse({ colour: '#ffffff', foot: -0.01 }).success).toBe(false);
    const at = (y: number, x = 0, foot?: number) => {
      const p = stageParams({ camera: { keys: [{ atMs: 0, zoom: 2, x, y, ease: 'snap' }] } });
      return RenderStageParams.safeParse({ ...p, set: { ...p.set, ...(foot === undefined ? {} : { foot }) } });
    };
    expect(at(0.25).success).toBe(true);
    expect(at(0.3).success).toBe(false);
    expect(at(0.3, 0, 0.1).success).toBe(true);
    expect(at(0.35, 0, 0.1).success).toBe(true);
    expect(at(0.36, 0, 0.1).success).toBe(false);
    // Never up or sideways past the picture.
    expect(at(-0.3, 0, 0.1).success).toBe(false);
    expect(at(0, 0.3, 0.1).success).toBe(false);
  });
});
