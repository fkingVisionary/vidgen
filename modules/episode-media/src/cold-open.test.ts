import { describe, expect, it } from 'vitest';
import {
  CLIP_EDGE_MS,
  clipExtractArgs,
  clipKeyOf,
  clipNameOf,
  clipSourceOf,
  clipWindow,
  coldOpenScenesOf,
  cornerLumaArgs,
  firstShotMidMs,
  parseCornerLuma,
  parseFrameClaimKey,
  selectColdOpenClips,
  spoilerLineMs,
  spoilerShotKeys,
  type ColdOpenShot,
  type ColdOpenStory,
} from './cold-open.ts';

/** A story render of six 10 s shots; shots linked to claims as given; the last two in its payoff. */
function story(key: string, links: Record<string, string[]>, o: { spoilers?: string[]; renderId?: string } = {}): ColdOpenStory {
  const shots: ColdOpenShot[] = ['SH001', 'SH002', 'SH003', 'SH004', 'SH005', 'SH006'].map((shotKey, i) => ({
    shotKey,
    startMs: i * 10_000,
    endMs: (i + 1) * 10_000,
    claimKeys: links[shotKey] ?? [],
    spoiler: (o.spoilers ?? ['SH005', 'SH006']).includes(shotKey),
  }));
  return { key, title: `Story ${key}`, renderId: o.renderId ?? `render-${key}`, durationMs: 60_000, shots };
}

const scene = (key: string, claimKeys: string[], durationMs = 4_000) => ({ key, blockKeys: [key], claimKeys, durationMs });

describe('the spoiler rule', () => {
  it('excludes every shot that reaches into the last 20% of the narration', () => {
    const shots = [
      { shotKey: 'SH001', endMs: 100_000 },
      { shotKey: 'SH002', endMs: 240_000 },
      { shotKey: 'SH003', endMs: 241_000 },
      { shotKey: 'SH004', endMs: 300_000 },
    ];
    expect([...spoilerShotKeys(shots, 300_000)]).toEqual(['SH003', 'SH004']);
  });

  it('never picks a spoiler shot, even when it overlaps the claims best', () => {
    const s1 = story('S1', { SH002: ['C001'], SH005: ['C001', 'C002'] });
    const picked = selectColdOpenClips([scene('1.2', ['S1:C001', 'S1:C002'])], [s1]);
    expect(picked.clips.map((c) => c.shotKey)).toEqual(['SH002']);
    expect(picked.clips[0]!.overlap).toBe(1);
  });

  it('keeps a clip that runs past its shot before the spoiler line', () => {
    const s1 = story('S1', { SH004: ['C003'] });
    expect(spoilerLineMs(s1)).toBe(40_000);
    // SH004 is 30–40 s: a 15 s scene cannot start there; it is moved back to end at the spoiler line.
    const picked = selectColdOpenClips([scene('1.2', ['S1:C003'], 15_000)], [s1]);
    expect(picked.clips[0]).toMatchObject({ shotKey: 'SH004', inMs: 25_000, outMs: 40_000, padded: true });
  });

  it('falls back to the presenter when every linked shot is a spoiler', () => {
    const s1 = story('S1', { SH005: ['C005'], SH006: ['C005'] });
    const picked = selectColdOpenClips([scene('1.2', ['S1:C005'])], [s1]);
    expect(picked.clips).toEqual([]);
    expect(picked.fallbacks).toEqual([{ sceneKey: '1.2', reason: 'every shot of S1 linked to its claims is in its last 20%' }]);
  });
});

describe('the choice of shot', () => {
  it('picks the greatest claim overlap, then the longest shot, across the stories a scene cites', () => {
    const s1 = story('S1', { SH001: ['C001'], SH002: ['C001', 'C002'], SH003: ['C002'] });
    const s2: ColdOpenStory = {
      ...story('S2', {}),
      shots: [
        { shotKey: 'SH001', startMs: 1_000, endMs: 5_000, claimKeys: ['C001', 'C002'], spoiler: false },
        { shotKey: 'SH002', startMs: 5_000, endMs: 19_000, claimKeys: ['C001', 'C002'], spoiler: false },
        { shotKey: 'SH003', startMs: 19_000, endMs: 60_000, claimKeys: [], spoiler: true },
      ],
    };
    // S1:SH002 and both S2 shots overlap two claims; S2:SH002 is the longest.
    const picked = selectColdOpenClips([scene('1.2', ['S1:C001', 'S1:C002', 'S2:C001', 'S2:C002'])], [s1, s2]);
    expect(picked.clips[0]).toMatchObject({ storyKey: 'S2', shotKey: 'SH002', overlap: 2, inMs: 5_000, outMs: 9_000, padded: false, storyTitle: 'Story S2', renderId: 'render-S2' });
  });

  it('gives each scene its own shot while another fits, and is the same for the same inputs', () => {
    const s1 = story('S1', { SH001: ['C001'], SH002: ['C001'] });
    const scenes = [scene('1.2', ['S1:C001']), scene('1.3', ['S1:C001']), scene('1.4', ['S1:C001'])];
    const picked = selectColdOpenClips(scenes, [s1]);
    // Equal shots: the earlier first, then the other; the third scene has no fresh shot left and takes the best again.
    expect(picked.clips.map((c) => [c.sceneKey, c.shotKey])).toEqual([
      ['1.2', 'SH001'],
      ['1.3', 'SH002'],
      ['1.4', 'SH001'],
    ]);
    expect(selectColdOpenClips(scenes, [s1])).toEqual(picked);
  });

  it('never cuts from the render’s fade in', () => {
    const s1 = story('S1', { SH001: ['C001'] });
    expect(selectColdOpenClips([scene('1.2', ['S1:C001'])], [s1]).clips[0]).toMatchObject({ inMs: CLIP_EDGE_MS, outMs: CLIP_EDGE_MS + 4_000 });
  });

  it('falls back to the presenter for a scene without story claims, an unknown story or an unlinked claim', () => {
    const s1 = story('S1', { SH001: ['C001'] });
    const picked = selectColdOpenClips([scene('1.1', []), scene('1.2', ['S3:C001']), scene('1.3', ['S1:C004']), scene('1.4', ['S1:C001'])], [s1]);
    expect(picked.clips.map((c) => c.sceneKey)).toEqual(['1.4']);
    expect(picked.fallbacks).toEqual([
      { sceneKey: '1.1', reason: 'it cites no story claim' },
      { sceneKey: '1.2', reason: 'S3 has no render' },
      { sceneKey: '1.3', reason: 'no shot of S1 is linked to C004' },
    ]);
  });

  it('falls back when a story has too little footage before its payoff for the scene', () => {
    const s1 = story('S1', { SH001: ['C001'] });
    const picked = selectColdOpenClips([scene('1.2', ['S1:C001'], 45_000)], [s1]);
    expect(picked.fallbacks[0]!.reason).toBe('S1 has less than 45.0 s of footage before its last 20%');
  });
});

describe('the clip and the still', () => {
  it('aligns the range on frames and makes it as long as the scene', () => {
    const s1 = story('S1', {});
    expect(clipWindow({ startMs: 10_010, endMs: 20_000 }, 2_990, s1)).toEqual({ inMs: 10_033, outMs: 13_033, padded: false });
    expect(clipWindow({ startMs: 0, endMs: 50_000 }, 39_700, s1)).toBeNull();
  });

  it('cuts video only, frame-accurately, re-encoded', () => {
    const args = clipExtractArgs('story.mp4', 'clip.mp4', 10_033, 13_033);
    expect(args.join(' ')).toBe('-hide_banner -v error -y -ss 10.033 -i story.mp4 -t 3 -map 0:v:0 -an -c:v libx264 -preset medium -crf 18 -pix_fmt yuv420p -r 30 -fps_mode cfr -fflags +bitexact clip.mp4');
    expect(clipKeyOf({ renderId: 'r1', inMs: 10_033, outMs: 13_033 })).toBe('r1:10033-13033');
  });

  it('reads the frame’s claim keys and builds the scenes from the spans', () => {
    expect(parseFrameClaimKey('S2:C014')).toEqual({ story: 'S2', claim: 'C014' });
    expect(parseFrameClaimKey('C014')).toBeNull();
    const claims: Record<string, string[]> = { '1.1': [], '1.2': ['S1:C001'], '1.3': ['S1:C001', 'S2:C002'] };
    expect(coldOpenScenesOf([{ blockKeys: ['1.1'], startMs: 0, endMs: 2_000 }, { blockKeys: ['1.2', '1.3'], startMs: 2_000, endMs: 6_000 }], (k) => claims[k] ?? [])).toEqual([
      { key: '1.1', blockKeys: ['1.1'], claimKeys: [], durationMs: 2_000 },
      { key: '1.2', blockKeys: ['1.2', '1.3'], claimKeys: ['S1:C001', 'S2:C002'], durationMs: 4_000 },
    ]);
  });

  it('takes a transition’s still at the middle of the next story’s first shot', () => {
    expect(firstShotMidMs([{ startMs: 0, endMs: 4_000, shotKey: 'SH001' }, { startMs: 4_000, endMs: 9_000, shotKey: 'SH002' }])).toBe(2_000);
    expect(firstShotMidMs([{ startMs: 0, endMs: 1_000, shotKey: null }, { startMs: 1_000, endMs: 2_010, shotKey: 'SH001' }])).toBe(1_500);
  });
});

describe('a clip under a story’s narrator (SW-024)', () => {
  const clip = { renderId: 'r1', inMs: 10_033, outMs: 13_033 };

  it('is rendered again without him where its range meets one of his windows, frames a..b of the render', () => {
    // He stands in from 12 s to 20 s: the clip's last second meets him.
    const source = clipSourceOf(clip, { windows: [{ fromMs: 12_000, toMs: 20_000 }] });
    expect(source).toEqual({ kind: 'clean', frameRange: [301, 390] });
    // Its frames are the clip's: 90 at 30 fps, as the cut's 3 s.
    expect(source.kind === 'clean' && source.frameRange[1] - source.frameRange[0] + 1).toBe(90);
    // At another frame rate, on that clock.
    expect(clipSourceOf(clip, { windows: [{ fromMs: 0, toMs: 60_000 }] }, 25)).toEqual({ kind: 'clean', frameRange: [251, 325] });
  });

  it('is cut from the render as before where he is away, or the render has no narrator', () => {
    expect(clipSourceOf(clip, null)).toEqual({ kind: 'cut' });
    expect(clipSourceOf(clip, { windows: [] })).toEqual({ kind: 'cut' });
    // Windows that end where the clip starts, or start where it ends, do not meet it.
    expect(clipSourceOf(clip, { windows: [{ fromMs: 0, toMs: 10_033 }, { fromMs: 13_033, toMs: 30_000 }] })).toEqual({ kind: 'cut' });
  });

  it('is stored and named apart from the cut of the same range', () => {
    const clean = clipSourceOf(clip, { windows: [{ fromMs: 0, toMs: 60_000 }] });
    expect(clipKeyOf(clip, clean)).toBe('r1:10033-13033:clean');
    expect(clipNameOf(clip, clean)).toBe('r1-10033-13033-clean');
    // The cut's key and name are as before.
    expect(clipKeyOf(clip, { kind: 'cut' })).toBe('r1:10033-13033');
    expect(clipNameOf(clip)).toBe('r1-10033-13033');
  });
});

describe('the light in the narrator’s corner of a clip', () => {
  it('crops his reserved box and prints each frame’s mean luma', () => {
    expect(cornerLumaArgs('clip.mp4', { x0: 0, x1: 0.18, y0: 0.5, y1: 1 }).join(' ')).toBe(
      '-hide_banner -v error -i clip.mp4 -an -vf crop=w=iw*0.1800:h=ih*0.5000:x=iw*0.0000:y=ih*0.5000,signalstats,metadata=mode=print:key=lavfi.signalstats.YAVG:file=- -f null -',
    );
  });

  it('averages the frames and stretches the video range to the full one', () => {
    const out = (ys: number[]) => ys.map((y, i) => `frame:${i} pts:${i * 512} pts_time:${i / 30}\nlavfi.signalstats.YAVG=${y}\n`).join('');
    expect(parseCornerLuma(out([16, 16]))).toBe(0);
    expect(parseCornerLuma(out([235]))).toBe(255);
    expect(parseCornerLuma(out([40, 46]))).toBeCloseTo(((43 - 16) * 255) / 219, 6);
    // Out of range values are clamped; no frame read is null.
    expect(parseCornerLuma(out([10]))).toBe(0);
    expect(parseCornerLuma('')).toBeNull();
  });
});
