import { describe, expect, it } from 'vitest';
import { DEFAULT_RENDER_STYLE, RENDER_SPEC_VERSION, RenderAsset, RenderScene, RenderSpec } from './render-spec.ts';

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
      motion('motion', 5000, 6000, { transitionIn: 'dip', params: { kind: 'kinetic', text: 'worth more than a house' } }),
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

describe('RenderAsset', () => {
  it('takes URLs and relative public paths only', () => {
    for (const ok of ['art/a.png', 'a.png', 'https://x.example/a.png', 'http://localhost:3000/a.png']) expect(RenderAsset.safeParse(ok).success).toBe(true);
    for (const bad of ['/etc/passwd', '../a.png', 'art/../../a.png', 'file:///a.png', 'data:image/png;base64,AAA', '']) {
      expect(RenderAsset.safeParse(bad).success).toBe(false);
    }
  });
});
